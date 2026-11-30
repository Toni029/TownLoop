import type { RemovalState } from "./removalResult";

export type RemovalCollection = "discussion_feed" | "marketplace_posts" | "work_orders";
export type RemovalEntry = { state: "working" | "removed" | "failed"; error?: string };
type Target = { collection: RemovalCollection; id: string };
type Session = {
  entries: ReadonlyMap<string, RemovalEntry>;
  listeners: Set<() => void>;
};
type Dependencies = {
  currentUser: () => string | undefined;
  remember: (uid: string, key: string) => Promise<void>;
  forget: (uid: string, key: string) => Promise<void>;
  pending: (uid: string) => Promise<string[]>;
  status: (target: Target) => Promise<RemovalState>;
  remove: (target: Target) => Promise<RemovalState>;
  pause: () => Promise<void>;
  now: () => number;
};

const collections = new Set(["discussion_feed", "marketplace_posts", "work_orders"]);
const keyFor = ({ collection, id }: Target) => collection + ":" + id;
const errorCode = (error: unknown) => (error as { code?: string } | null)?.code?.split("/").at(-1);

function rejection(error: unknown, now: number) {
  switch (errorCode(error)) {
    case "permission-denied":
    case "unauthenticated":
      return "You don’t have permission to delete this item. Sign in again if your session expired.";
    case "not-found":
      return "This item is no longer available.";
    case "failed-precondition": {
      const retryAt = (error as { details?: { retryAt?: number } }).details?.retryAt;
      return typeof retryAt === "number" && retryAt > now
        ? "This attachment is still protected by an upload. Try again in about " + Math.ceil((retryAt - now) / 60_000) + " min."
        : "This item cannot be deleted safely. It may be held for review or share an attachment.";
    }
  }
}

export function createRemovalQueue(deps: Dependencies) {
  const sessions = new Map<string, Session>();
  const session = (uid: string) => {
    const active = sessions.get(uid) ?? { entries: new Map(), listeners: new Set<() => void>() };
    sessions.set(uid, active);
    return active;
  };
  function publish(uid: string, key: string, entry: RemovalEntry) {
    const active = session(uid);
    active.entries = new Map(active.entries).set(key, entry);
    active.listeners.forEach(listener => listener());
  }

  // Firestore is authoritative. A lost response never triggers a second removal.
  async function run(uid: string, target: Target, submit: boolean) {
    const key = keyFor(target);
    if (!uid || deps.currentUser() !== uid || session(uid).entries.get(key)?.state === "working" ||
        session(uid).entries.get(key)?.state === "removed") return;
    publish(uid, key, { state: "working" });
    let keepForRecovery = false;
    function checkAccount() {
      if (deps.currentUser() !== uid) throw new Error("Account changed");
    }
    try {
      if (submit) await deps.remember(uid, key);
      checkAccount();
      let result = await deps.status(target);
      if (result.status === "ready" && submit) {
        checkAccount();
        try {
          result = await deps.remove(target);
        } catch (error) {
          if (rejection(error, deps.now())) throw error;
          keepForRecovery = true;
          checkAccount();
          result = await deps.status(target);
        }
      }
      const started = deps.now();
      while (result.status === "working" && deps.now() - started < 130_000) {
        keepForRecovery = true;
        await deps.pause();
        checkAccount();
        result = await deps.status(target);
      }
      checkAccount();
      if (result.status === "removed") {
        publish(uid, key, { state: "removed" });
        keepForRecovery = false;
      } else {
        keepForRecovery = result.status !== "ready";
        publish(uid, key, { state: "failed", error: result.status === "ready"
          ? "Deletion didn’t finish. Tap Delete to try again."
          : "Couldn’t confirm deletion. Tap Delete to check again." });
      }
    } catch (error) {
      const reason = rejection(error, deps.now());
      keepForRecovery = !reason;
      publish(uid, key, { state: "failed", error: reason ?? "Couldn’t confirm deletion. Tap Delete to check again." });
    } finally {
      if (!keepForRecovery) void deps.forget(uid, key).catch(() => {});
    }
  }

  return {
    snapshot: (uid: string) => session(uid).entries,
    subscribe(uid: string, listener: () => void) {
      const listeners = session(uid).listeners;
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: (uid: string, target: Target) => run(uid, target, true),
    async restore(uid: string) {
      if (!uid || deps.currentUser() !== uid) return;
      const keys = await deps.pending(uid).catch(() => []);
      await Promise.all(keys.map(key => {
        const [collection, id, extra] = key.split(":");
        if (collections.has(collection) && /^[A-Za-z0-9_-]{1,128}$/.test(id) && extra === undefined) {
          return run(uid, { collection: collection as RemovalCollection, id }, false);
        }
      }));
    },
  };
}
