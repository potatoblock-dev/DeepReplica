import { unzipSync, zipSync, type Zippable } from "fflate";

/** Upper bound for a history archive; larger files are rejected before parsing. */
export const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024;

export type ArchiveZipEntry = {
  path: string;
  data: Uint8Array | string;
};

export type ArchiveZip = {
  /** Entry path (NFC) to raw bytes. */
  entries: Map<string, Uint8Array>;
};

const encoder = new TextEncoder();

/** Rejects entry names that could escape the archive root when written to disk. */
function assertSafePath(path: string): void {
  const segments = path.split("/");
  const unsafe =
    path.length === 0 ||
    path.startsWith("/") ||
    segments.some((part) => part === ".." || part === "" || part === ".");
  if (unsafe) {
    throw new Error(`归档包含非法路径「${path}」`);
  }
}

/**
 * Builds an uncompressed (STORE) ZIP from ordered entries.
 * STORE matches the official exporter and keeps the archive readable by both
 * chat-demo and chat.deepseek.com importers.
 */
export function buildZip(entries: ArchiveZipEntry[]): Blob {
  const zippable: Zippable = {};
  for (const entry of entries) {
    assertSafePath(entry.path);
    zippable[entry.path] =
      typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
  }
  // level 0 = stored, no deflate.
  const bytes = zipSync(zippable, { level: 0 });
  // Copy into a fresh ArrayBuffer-backed view so it is a valid BlobPart.
  return new Blob([new Uint8Array(bytes)], { type: "application/zip" });
}

/** Reads every entry of a history ZIP, rejecting oversized or unsafe archives. */
export async function readZip(file: File): Promise<ArchiveZip> {
  if (file.size > MAX_ARCHIVE_BYTES) {
    throw new Error("归档超过 500 MB，无法导入");
  }
  const buffer = new Uint8Array(await file.arrayBuffer());
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(buffer);
  } catch {
    throw new Error("无法读取压缩包，请确认是 DeepSeek 导出的 zip 文件");
  }
  const entries = new Map<string, Uint8Array>();
  for (const [path, bytes] of Object.entries(raw)) {
    // Skip directory markers; only files carry payloads.
    if (path.endsWith("/")) {
      continue;
    }
    assertSafePath(path);
    // Archive paths are compared in NFC so macOS (NFD) names still resolve.
    entries.set(path.normalize("NFC"), bytes);
  }
  if (entries.size === 0) {
    throw new Error("压缩包为空");
  }
  return { entries };
}

const decoder = new TextDecoder("utf-8");

/** Parses one archive entry as JSON with a Chinese error message. */
export function readJsonEntry(bytes: Uint8Array, path: string): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    throw new Error(`归档中的「${path}」不是合法 JSON`);
  }
}

/** Encodes a data URL (base64 or percent-encoded) into raw bytes. */
export function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) {
    return null;
  }
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  try {
    if (!meta.includes(";base64")) {
      return encoder.encode(decodeURIComponent(payload));
    }
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

