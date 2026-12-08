import * as FS from "expo-file-system/legacy";
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";

let picking = false;
export const activeUploadCopies = new Set<string>();

export async function withNewsletterPicker<T>(pick: () => Promise<T>): Promise<T | null> {
  if (picking) return null;
  picking = true;
  try { return await pick(); }
  finally { picking = false; }
}

/** Android names its own cache copy before the upload takes ownership. */
export async function removeAbandonedNewsletterCopies() {
  if (picking) return;
  try {
    const names = await FS.readDirectoryAsync(Paths.cache.uri);
    for (const name of names) {
      if (!/^townloop-private-\d+_.+-newsletter-upload-\d+-[a-z0-9]+\.pdf$/.test(name)) continue;
      const file = new File(Paths.cache, name);
      if (!activeUploadCopies.has(file.uri)) await FS.deleteAsync(file.uri, { idempotent: true });
    }
    if (!picking && Platform.OS === "android") {
      const pickerCache = new Directory(Paths.cache, "DocumentPicker");
      if (pickerCache.exists) pickerCache.delete();
    }
  } catch { /* Cache reclamation is best effort. */ }
}
