import type { Conversation } from "../store/conversations";
import { INDEX_PATH, MANIFEST_PATH } from "./format";
import { toIndexEntry, toSessionFile, manifestJson } from "./toArchive";
import { buildZip, type ArchiveZipEntry } from "./zip";

export type HistoryDownload = {
  fileName: string;
  blob: Blob;
};

/** `deepseek_data-2026-12-09.zip` using the local calendar date. */
function archiveFileName(now: number): string {
  const date = new Date(now);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `deepseek_data-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.zip`;
}

/**
 * Builds a v3 history archive for every non-empty conversation.
 * Entry order matches the official exporter: manifest, sessions, index, images.
 */
export function buildHistoryArchive(
  conversations: Conversation[],
  now = Date.now(),
): HistoryDownload {
  const exported = conversations
    .filter((conversation) => conversation.messages.length > 0)
    .map((conversation) => toSessionFile(conversation));

  const entries: ArchiveZipEntry[] = [
    { path: MANIFEST_PATH, data: manifestJson() },
  ];
  for (const session of exported) {
    entries.push({
      path: `chat_sessions/${session.file.id}.json`,
      data: JSON.stringify(session.file),
    });
  }
  entries.push({
    path: INDEX_PATH,
    data: JSON.stringify(exported.map((session) => toIndexEntry(session.file))),
  });
  for (const session of exported) {
    for (const image of session.images) {
      entries.push({ path: image.path, data: image.bytes });
    }
  }
  return { fileName: archiveFileName(now), blob: buildZip(entries) };
}

/** Triggers a browser download for an archive blob. */
export function downloadArchive(download: HistoryDownload): void {
  const url = URL.createObjectURL(download.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = download.fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the navigation a tick before releasing the object URL.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
