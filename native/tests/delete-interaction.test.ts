import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import vm from "node:vm";
import { createRemovalQueue, type RemovalCollection } from "../src/media/removalQueue.ts";
import type { RemovalState } from "../src/media/removalResult.ts";

const actor = "resident";
const target = { collection: "discussion_feed" as const, id: "photo" };
const key = "discussion_feed:photo";
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture() {
  const remembered = new Set<string>();
  const calls: string[] = [];
  const completions = new Map<string, RemovalState>();
  const responses = new Map<string, ReturnType<typeof deferred<RemovalState>>>();
  const pauses: (() => void)[] = [];
  let account = actor;
  let now = 0;
  const deps = {
    currentUser: () => account,
    remember: async (uid: string, key: string) => { remembered.add(uid + "/" + key); },
    forget: async (uid: string, key: string) => { remembered.delete(uid + "/" + key); },
    pending: async (uid: string) => [...remembered].filter(value => value.startsWith(uid + "/")).map(value => value.slice(uid.length + 1)),
    status: async (value: { id: string }) => completions.get(value.id) ?? { status: "ready" },
    remove: async (value: { id: string }) => {
      calls.push(value.id);
      return responses.get(value.id)?.promise ?? { status: "removed" };
    },
    pause: () => new Promise<void>(resolve => pauses.push(resolve)),
    now: () => now,
  };
  return {
    queue: createRemovalQueue(deps), restart: () => createRemovalQueue(deps), remembered, calls, completions, responses,
    advance: () => { now += 3000; pauses.splice(0).forEach(resolve => resolve()); },
    switchTo: (next: string) => { account = next; },
  };
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test("the native Yes handler closes confirmation first, without waiting for deletion", () => {
  const events: string[] = [];
  const exports: Record<string, any> = {};
  const jsx = (type: unknown, props: unknown) => ({ type, props });
  const source = readFileSync(new URL("../src/media/DeleteFeedback.tsx", import.meta.url), "utf8");
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  }}).outputText, {
    exports,
    require: (key: string) => key === "react/jsx-runtime" ? { jsx, jsxs: jsx } :
      key === "react-native" ? { View: "View" } : { Action: "Action", Copy: "Copy" },
  });
  const props = { prompt: "Delete?", disabled: false, onCancel: () => events.push("closed"),
    onConfirm: () => { events.push("started"); return new Promise(() => {}); } };
  for (const prompt of ["Delete this post?", "Delete this listing?", "Delete this work order?"]) {
    const confirm = exports.DeleteConfirmation({ ...props, prompt });
    const yes = confirm.props.children.find((child: any) => child.props.label === "Yes");
    assert.equal(yes.props.onPress(), undefined);
    assert.deepEqual(events.splice(0), ["closed", "started"]);
    const cancel = confirm.props.children.find((child: any) => child.props.label === "Cancel");
    cancel.props.onPress();
    assert.deepEqual(events.splice(0), ["closed"]);
  }
  for (const entry of [{ state: "working" }, { state: "failed", error: "Try again." }]) {
    const feedback = exports.DeleteFeedback({ entry });
    assert.equal(feedback.type, "View");
    assert.equal(feedback.props.accessibilityLiveRegion, "polite");
    assert.equal(feedback.props.children.props.children, entry.error ?? "Deleting…");
  }
  assert.equal(exports.DeleteFeedback({ entry: { state: "removed" } }), null);
});

test("a slow photo delete deduplicates taps and leaves a different item actionable", async () => {
  const f = fixture();
  const response = deferred<RemovalState>();
  f.responses.set(target.id, response);
  const seen: string[] = [];
  const unmount = f.queue.subscribe(actor, () => seen.push(f.queue.snapshot(actor).get(key)!.state));
  const first = f.queue.start(actor, target);
  await f.queue.start(actor, target);
  await f.queue.start(actor, { collection: "marketplace_posts", id: "listing" });
  assert.deepEqual(f.calls, ["photo", "listing"]);
  assert.equal(f.queue.snapshot(actor).get(key)?.state, "working");
  unmount();
  response.resolve({ status: "removed" });
  await first;
  assert.ok(seen.every(state => state === "working"));
  assert.equal(f.queue.snapshot(actor).get(key)?.state, "removed");
});

test("restart or returning to a screen watches an existing job and never submits it again", async () => {
  const f = fixture();
  f.remembered.add(actor + "/" + key);
  f.completions.set(target.id, { status: "working" });
  const restarted = f.restart();
  const run = restarted.restore(actor);
  await settle();
  assert.equal(restarted.snapshot(actor).get(key)?.state, "working");
  f.completions.set(target.id, { status: "removed" });
  f.advance();
  await run;
  assert.equal(restarted.snapshot(actor).get(key)?.state, "removed");
  assert.deepEqual(f.calls, []);
  assert.equal(f.remembered.size, 0);
});

test("a timed-out callable reconciles completion without retrying the write", async () => {
  const f = fixture();
  const response = deferred<RemovalState>();
  f.responses.set(target.id, response);
  const run = f.queue.start(actor, target);
  await settle();
  f.completions.set(target.id, { status: "working" });
  response.reject({ code: "functions/deadline-exceeded" });
  await settle();
  assert.equal(f.queue.snapshot(actor).get(key)?.state, "working");
  f.completions.set(target.id, { status: "removed" });
  f.advance();
  await run;
  assert.equal(f.queue.snapshot(actor).get(key)?.state, "removed");
  assert.deepEqual(f.calls, ["photo"]);
});

test("Storage failure leaves the item available for deliberate retry; restricted deletion is inline", async () => {
  const f = fixture();
  const response = deferred<RemovalState>();
  f.responses.set(target.id, response);
  const failed = f.queue.start(actor, target);
  await settle();
  response.reject({ code: "functions/unavailable" });
  await failed;
  assert.match(f.queue.snapshot(actor).get(key)?.error ?? "", /Tap Delete to try again/);
  f.responses.delete(target.id);
  await f.queue.start(actor, target);
  assert.equal(f.queue.snapshot(actor).get(key)?.state, "removed");
  for (const role of ["crew", "admin", "vip", "resident"]) {
    f.switchTo(role);
    const restricted = { collection: "work_orders" as RemovalCollection, id: role };
    const denied = deferred<RemovalState>();
    f.responses.set(role, denied);
    const run = f.queue.start(role, restricted);
    denied.reject({ code: "functions/permission-denied" });
    await run;
    assert.match(f.queue.snapshot(role).get("work_orders:" + role)?.error ?? "", /permission/);
  }
});

test("account switching cannot reuse another resident’s pending job", async () => {
  const f = fixture();
  f.remembered.add(actor + "/" + key);
  f.switchTo("another");
  await f.queue.restore("another");
  await f.queue.start(actor, target);
  assert.equal(f.queue.snapshot("another").size, 0);
  assert.deepEqual(f.calls, []);
});
