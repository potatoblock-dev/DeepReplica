import { idbRequest, openDb } from "../db/openDb";

/** Local original bytes for an attachment imported from a history archive. */
export type StoredFile = {
  id: string;
  blob: Blob;
};

/** Stores an imported original so it can be re-uploaded on demand. */
export async function putFileBlob(id: string, blob: Blob): Promise<void> {
  const db = await openDb();
  await idbRequest(
    db
      .transaction("files", "readwrite")
      .objectStore("files")
      .put({ id, blob } satisfies StoredFile),
  );
}

/** Reads an imported original, or null when it was never stored or was cleared. */
export async function getFileBlob(id: string): Promise<Blob | null> {
  const db = await openDb();
  const row = (await idbRequest(
    db.transaction("files", "readonly").objectStore("files").get(id),
  )) as StoredFile | undefined;
  return row?.blob ?? null;
}

/** Clears every stored original; used when the archive replaces all history. */
export async function clearFiles(): Promise<void> {
  const db = await openDb();
  await idbRequest(db.transaction("files", "readwrite").objectStore("files").clear());
}
