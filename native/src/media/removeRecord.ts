import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../lib/firebase";
import { confirmRemoval, type RemovalState } from "./removalResult";
import type { RemovalCollection } from "./removalQueue";

type RemovalRequest = { collection: RemovalCollection; id: string; action?: "status" };
const callRemoval = async (data: RemovalRequest, timeout: number) =>
  (await httpsCallable<RemovalRequest, RemovalState>(getFunctions(app, "us-central1"), "secureRemoveRecord", { timeout })(data)).data;

export const checkRecordRemoval = (target: RemovalRequest) => callRemoval({ ...target, action: "status" }, 5_000);
export const requestRecordRemoval = (target: RemovalRequest) => callRemoval(target, 65_000);

export async function removeRecord(collection: RemovalCollection, id: string) {
  const target = { collection, id };
  await confirmRemoval(() => requestRecordRemoval(target), () => checkRecordRemoval(target));
}
