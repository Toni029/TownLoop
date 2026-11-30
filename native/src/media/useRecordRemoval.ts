import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { auth } from "../lib/firebase";
import { checkRecordRemoval, requestRecordRemoval } from "./removeRecord";
import { createRemovalQueue, type RemovalCollection } from "./removalQueue";

const prefix = (uid: string) => "townloop:secure-delete:v1:" + uid + ":";
const queue = createRemovalQueue({
  currentUser: () => auth.currentUser?.uid,
  remember: (uid, key) => AsyncStorage.setItem(prefix(uid) + key, "1"),
  forget: (uid, key) => AsyncStorage.removeItem(prefix(uid) + key),
  pending: async uid => (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix(uid))).map(key => key.slice(prefix(uid).length)),
  status: checkRecordRemoval,
  remove: requestRecordRemoval,
  pause: () => new Promise(resolve => setTimeout(resolve, 3_000)),
  now: Date.now,
});

export function useRecordRemoval(uid: string) {
  const subscribe = useCallback((listener: () => void) => queue.subscribe(uid, listener), [uid]);
  const snapshot = useCallback(() => queue.snapshot(uid), [uid]);
  const entries = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    void queue.restore(uid);
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active") void queue.restore(uid);
    });
    return () => subscription.remove();
  }, [uid]);
  const start = useCallback((collection: RemovalCollection, id: string) => queue.start(uid, { collection, id }), [uid]);
  return { entries, start };
}
