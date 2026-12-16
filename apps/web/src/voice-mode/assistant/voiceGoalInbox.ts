import type { StoreOnce } from "./voiceGoalDelivery";

// Store only identifiers. Reopening an item always requires a fresh scoped server read.
function inbox() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("t3-voice-goals", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("deliveries");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
}

export const storeVoiceGoalOnce: StoreOnce = async ({ origin, requestId, deliveryId }) => {
  if (!deliveryId) throw new Error("Missing voice delivery ID");
  const db = await inbox();
  try {
    return await new Promise<"stored" | "duplicate">((resolve, reject) => {
      const tx = db.transaction("deliveries", "readwrite", { durability: "strict" });
      const store = tx.objectStore("deliveries");
      const key = [origin.environmentId, origin.callId, requestId, deliveryId];
      const existing = store.getKey(key);
      existing.onsuccess = () => {
        if (existing.result === undefined) store.add(requestId, key);
      };
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(existing.result === undefined ? "stored" : "duplicate");
    });
  } finally {
    db.close();
  }
};

export async function savedVoiceGoalIds(environmentId: string, callId: string) {
  const db = await inbox();
  try {
    return await new Promise<readonly string[]>((resolve, reject) => {
      const prefix = [environmentId, callId];
      const range = IDBKeyRange.bound(prefix, [...prefix, []], false, true);
      const tx = db.transaction("deliveries", "readonly");
      const ids = tx.objectStore("deliveries").getAll(range);
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () =>
        resolve(ids.result.filter((id): id is string => typeof id === "string"));
    });
  } finally {
    db.close();
  }
}
