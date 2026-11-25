import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../lib/firebase";

type RemovableCollection = "discussion_feed" | "marketplace_posts" | "work_orders";

export async function removeRecord(collection: RemovableCollection, id: string) {
  const callable = httpsCallable<{ collection: RemovableCollection; id: string }, { status: string }>(
    getFunctions(app, "us-central1"),
    "secureRemoveRecord",
  );
  const result = await callable({ collection, id });
  if (result.data.status !== "removed") {
    throw new Error("Secure removal could not be confirmed. Tap Delete again to retry.");
  }
}
