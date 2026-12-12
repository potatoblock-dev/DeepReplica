import {
  replaceAllConversations,
  type Conversation,
  type MessageAttachment,
} from "../store/conversations";
import { clearFiles, putFileBlob } from "../store/files";
import { buildImagePreviewDataUrl } from "../utils/image";
import {
  INDEX_PATH,
  MANIFEST_PATH,
  parseSessionPath,
  sessionFilesDir,
  type SessionFile,
} from "./format";
import { checkManifest, readSessionFile, readSessionIndex } from "./schema";
import { toLocalSession } from "./toLocal";
import { readJsonEntry, readZip } from "./zip";

export type ImportSummary = {
  sessions: number;
  messages: number;
  images: number;
};

export type PreparedImport = {
  conversations: Conversation[];
  /** Stored originals keyed by `localFileId`. */
  files: Map<string, Blob>;
  summary: ImportSummary;
  fileName: string;
};

/** Detects an image MIME type from magic bytes; empty when unknown. */
function imageMime(bytes: Uint8Array): string {
  const startsWith = (...prefix: number[]): boolean =>
    prefix.every((byte, index) => bytes[index] === byte);
  const header = new TextDecoder("ascii").decode(bytes.subarray(0, 12));
  if (startsWith(0xff, 0xd8, 0xff)) {
    return "image/jpeg";
  }
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return "image/png";
  }
  if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) {
    return "image/gif";
  }
  if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP") {
    return "image/webp";
  }
  if (startsWith(0x42, 0x4d)) {
    return "image/bmp";
  }
  if (header.slice(4, 8) === "ftyp" && ["avif", "avis"].includes(header.slice(8, 12))) {
    return "image/avif";
  }
  return "";
}

/** Reads a required JSON entry or throws a user-facing error. */
function requireJson(
  entries: Map<string, Uint8Array>,
  path: string,
): unknown {
  const bytes = entries.get(path);
  if (!bytes) {
    throw new Error(`归档缺少 ${path}`);
  }
  return readJsonEntry(bytes, path);
}

/**
 * Parses and validates an archive without touching stored history.
 * Returns conversations plus the original image bytes they reference.
 */
export async function prepareImport(file: File): Promise<PreparedImport> {
  const zip = await readZip(file);
  const manifestBytes = zip.entries.get(MANIFEST_PATH);
  if (!manifestBytes) {
    throw new Error("不是 DeepSeek 导出的归档（缺少 manifest.json）");
  }
  checkManifest(readJsonEntry(manifestBytes, MANIFEST_PATH));

  const sessionPaths = new Map<string, string>();
  for (const path of zip.entries.keys()) {
    const id = parseSessionPath(path);
    if (id) {
      sessionPaths.set(id, path);
    }
  }
  if (sessionPaths.size === 0) {
    throw new Error("归档中没有任何对话");
  }

  // The index is optional for third-party exporters, but when present it must
  // list exactly the sessions carried by the archive.
  const indexBytes = zip.entries.get(INDEX_PATH);
  if (indexBytes) {
    const indexed = readSessionIndex(readJsonEntry(indexBytes, INDEX_PATH));
    const listed = new Set(indexed.map((entry) => entry.id));
    if (
      listed.size !== indexed.length ||
      listed.size !== sessionPaths.size ||
      [...listed].some((id) => !sessionPaths.has(id))
    ) {
      throw new Error("归档索引与对话文件不一致，可能已损坏");
    }
  }

  const conversations: Conversation[] = [];
  const files = new Map<string, Blob>();
  let messageCount = 0;

  for (const [sessionId, path] of sessionPaths) {
    const session = readSessionFile(requireJson(zip.entries, path)) as SessionFile;
    if (session.id !== sessionId) {
      throw new Error("归档中的对话 id 与文件名不一致");
    }
    const dir = sessionFilesDir(session.id);
    const imagesByPath = new Map<string, string>();

    for (const message of session.messages) {
      for (const fragment of message.fragments) {
        if (fragment.type !== "FILE") {
          continue;
        }
        for (const entry of fragment.files) {
          if (!entry.is_image || !entry.export_path) {
            continue;
          }
          const entryPath = entry.export_path.normalize("NFC");
          if (!entryPath.startsWith(dir)) {
            throw new Error("归档中的图片路径不属于所属对话");
          }
          const localId = `import-${entry.id}`;
          imagesByPath.set(entryPath, localId);
          const bytes = zip.entries.get(entryPath);
          if (bytes) {
            files.set(
              localId,
              new Blob([new Uint8Array(bytes)], { type: imageMime(bytes) || "image/*" }),
            );
          }
        }
      }
    }

    const { conversation } = toLocalSession(session, imagesByPath);
    await attachPreviews(conversation, files);
    conversations.push(conversation);
    messageCount += conversation.messages.length;
  }

  conversations.sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    conversations,
    files,
    summary: { sessions: conversations.length, messages: messageCount, images: files.size },
    fileName: file.name,
  };
}

/** Fills in the detected MIME type and a compressed preview for imported images. */
async function attachPreviews(
  conversation: Conversation,
  files: Map<string, Blob>,
): Promise<void> {
  for (const message of conversation.messages) {
    if (!message.attachments?.length) {
      continue;
    }
    const attachments: MessageAttachment[] = [];
    for (const attachment of message.attachments) {
      const blob = attachment.localFileId ? files.get(attachment.localFileId) : undefined;
      if (!blob) {
        attachments.push(attachment);
        continue;
      }
      const mime =
        blob.type && blob.type !== "image/*"
          ? blob.type
          : attachment.mime || "application/octet-stream";
      const preview = await buildImagePreviewDataUrl(
        new File([blob], attachment.name, { type: mime }),
      );
      attachments.push({
        ...attachment,
        mime,
        ...(preview ? { previewDataUrl: preview } : {}),
      });
    }
    message.attachments = attachments;
  }
}

/**
 * Applies a prepared import: replace all conversations in one transaction, then
 * swap the stored originals. A failure after the conversations commit only
 * leaves attachments without local bytes, never a half-replaced history.
 */
export async function commitImport(prepared: PreparedImport): Promise<void> {
  await replaceAllConversations(prepared.conversations);
  await clearFiles();
  for (const [id, blob] of prepared.files) {
    await putFileBlob(id, blob);
  }
}
