import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../lib/firebase";
import { confirmRemoval, type RemovalState } from "./removalResult";

type RemovableCollection = "discussion_feed" | "marketplace_posts" | "work_orders";
type RemovalRequest = { collection: RemovableCollection; id: string; action?: "status" };

export async function removeRecord(collection: RemovableCollection, id: string) {
  const functions = getFunctions(app, "us-central1");
  const status = httpsCallable<RemovalRequest, RemovalState>(functions, "secureRemoveRecord", { timeout: 4_000 });
  const remove = httpsCallable<RemovalRequest, RemovalState>(functions, "secureRemoveRecord", { timeout: 15_000 });
  await confirmRemoval(
    async () => (await remove({ collection, id })).data,
    async () => (await status({ collection, id, action: "status" })).data,
  );
}
