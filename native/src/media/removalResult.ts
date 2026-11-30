export type RemovalState = { status: string; retryAt?: number };
const uncertain = new Set(["aborted", "deadline-exceeded", "unavailable", "internal", "cancelled", "unknown"]);
const pending = "Secure deletion is still processing. You can leave this screen and check again shortly.";

export async function confirmRemoval(
  remove: () => Promise<RemovalState>,
  status: () => Promise<RemovalState>,
) {
  let current: RemovalState;
  try {
    current = await status();
  } catch (error) {
    const code = (error as { code?: string }).code?.split("/").at(-1);
    if (code === "permission-denied") throw new Error("You no longer have permission to delete this item.");
    if (code === "not-found") throw new Error("This item is no longer available.");
    throw new Error("Could not check deletion status. You can leave this screen and try again.");
  }
  if (current.status === "removed") return;
  if (current.status === "working") throw new Error(pending);
  if (current.status !== "ready") throw new Error("Deletion status is unavailable. Please try again.");

  try {
    if ((await remove()).status === "removed") return;
  } catch (error) {
    const details = error as { code?: string; details?: { retryAt?: number } };
    const code = details.code?.split("/").at(-1);
    if (code === "permission-denied") throw new Error("You no longer have permission to delete this item.");
    if (code === "failed-precondition") {
      const retryAt = details.details?.retryAt;
      if (typeof retryAt === "number" && retryAt > Date.now()) {
        throw new Error("The attachment is still protected by an upload or publishing authorization. Try again in about " + Math.ceil((retryAt - Date.now()) / 60000) + " min.");
      }
      throw new Error("This item cannot be removed safely right now. It may be held for review or share an attachment.");
    }
    if (code && !uncertain.has(code)) throw error;
  }

  const reconciled = await status().catch(() => null);
  if (reconciled?.status === "removed") return;
  if (reconciled?.status === "ready") throw new Error("Secure deletion did not finish. Tap Delete to try again.");
  throw new Error(pending);
}
