import type { FilePurpose } from "../api/files";
import type { MessageAttachment } from "../store/conversations";
import { escapeHtml } from "./escape";

export const MAX_PENDING_ATTACHMENTS = 5;

const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const TEXT_MAX_BYTES = 8 * 1024 * 1024;
const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;

const IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp"]);

const TEXT_EXT = new Set([
  "txt",
  "md",
  "markdown",
  "csv",
  "json",
  "jsonl",
  "ts",
  "tsx",
  "js",
  "jsx",
  "py",
  "rs",
  "go",
  "java",
  "c",
  "cpp",
  "h",
  "hpp",
  "css",
  "html",
  "xml",
  "yaml",
  "yml",
  "toml",
  "ini",
  "log",
  "sh",
  "sql",
]);

const SPREADSHEET_EXT = new Set(["xlsx", "xls"]);
const EBOOK_EXT = new Set(["epub", "mobi"]);
const DOCUMENT_EXT = new Set(["pdf", "doc", "docx", "ppt", "pptx"]);

/** `<input accept>` list for the composer file picker. */
export const ATTACHMENT_ACCEPT =
  "image/jpeg,image/png,image/gif,image/webp,.txt,.md,.markdown,.csv,.json,.jsonl,.ts,.tsx,.js,.jsx,.py,.rs,.go,.java,.c,.cpp,.h,.hpp,.css,.html,.xml,.yaml,.yml,.toml,.ini,.log,.sh,.sql,.xlsx,.xls,.epub,.mobi,.pdf,.doc,.docx,.ppt,.pptx";

export type AttachmentKind = "image" | "text" | "document";

export type ClassifiedAttachment = {
  kind: AttachmentKind;
  purpose: Extract<FilePurpose, "user_data" | "text_recognition">;
};

/** Draft attachment held only in memory until send uploads it. */
export type PendingAttachment = {
  id: string;
  file: File;
  kind: AttachmentKind;
  purpose: Extract<FilePurpose, "user_data" | "text_recognition">;
  /** Object URL for draft image preview; revoke on remove/clear. */
  previewUrl?: string;
};

/** Returns the lowercase file extension without the leading dot. */
function fileExt(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

/** Classifies a browser File for DeepSeek purpose mapping, or returns a Chinese error. */
export function classifyAttachment(
  file: File,
): { ok: true; value: ClassifiedAttachment } | { ok: false; error: string } {
  const ext = fileExt(file.name);
  const mime = (file.type || "").toLowerCase();

  if (IMAGE_MIME.has(mime) || IMAGE_EXT.has(ext)) {
    if (file.size > IMAGE_MAX_BYTES) {
      return { ok: false, error: `图片「${file.name}」超过 20 MiB 限制` };
    }
    return { ok: true, value: { kind: "image", purpose: "user_data" } };
  }

  if (DOCUMENT_EXT.has(ext) || mime === "application/pdf") {
    if (file.size > DOCUMENT_MAX_BYTES) {
      return { ok: false, error: `文档「${file.name}」超过 20 MiB 限制` };
    }
    return { ok: true, value: { kind: "document", purpose: "text_recognition" } };
  }

  if (
    TEXT_EXT.has(ext) ||
    SPREADSHEET_EXT.has(ext) ||
    EBOOK_EXT.has(ext) ||
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/javascript"
  ) {
    if (file.size > TEXT_MAX_BYTES) {
      return { ok: false, error: `文本「${file.name}」超过 8 MiB 限制` };
    }
    return { ok: true, value: { kind: "text", purpose: "user_data" } };
  }

  return {
    ok: false,
    error: `不支持的文件类型「${file.name}」。请选择图片、文本或 PDF/Office 文档。`,
  };
}

/** Builds a longest-side-512 JPEG data URL for persisted image previews. */
export async function buildImagePreviewDataUrl(file: File): Promise<string | undefined> {
  if (!file.type.startsWith("image/")) {
    return undefined;
  }
  // A corrupt or unsupported image must not fail the whole send; previews are optional.
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file);
    const maxSide = 512;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return undefined;
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", 0.72);
  } catch {
    return undefined;
  } finally {
    bitmap?.close();
  }
}

/** Creates a pending attachment with optional object-URL preview for images. */
export async function createPendingAttachment(
  file: File,
): Promise<{ ok: true; value: PendingAttachment } | { ok: false; error: string }> {
  const classified = classifyAttachment(file);
  if (!classified.ok) {
    return classified;
  }
  const id = crypto.randomUUID();
  let previewUrl: string | undefined;
  if (classified.value.kind === "image") {
    previewUrl = URL.createObjectURL(file);
  }
  return {
    ok: true,
    value: {
      id,
      file,
      kind: classified.value.kind,
      purpose: classified.value.purpose,
      previewUrl,
    },
  };
}

/** Revokes object URLs on pending attachments (call before drop/clear). */
export function revokePendingPreviews(items: PendingAttachment[]): void {
  for (const item of items) {
    if (item.previewUrl) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
}

/** Formats a byte size for chip captions. */
function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Renders the composer draft attachment strip above the textarea. */
export function renderAttachmentStrip(
  items: PendingAttachment[],
  opts: { removable: boolean; disabled?: boolean },
): string {
  if (items.length === 0) {
    return "";
  }
  const chips = items
    .map((item) => {
      const removeBtn = opts.removable
        ? `<button type="button" class="attach-remove" data-action="remove-attachment" data-id="${item.id}" title="移除" aria-label="移除附件" ${opts.disabled ? "disabled" : ""}>×</button>`
        : "";
      if (item.kind === "image" && item.previewUrl) {
        return `<div class="attach-chip attach-chip-image" data-attach-id="${item.id}">
          <img src="${escapeHtml(item.previewUrl)}" alt="${escapeHtml(item.file.name)}" />
          <span class="attach-chip-meta">${escapeHtml(item.file.name)}</span>
          ${removeBtn}
        </div>`;
      }
      return `<div class="attach-chip" data-attach-id="${item.id}">
        <span class="attach-chip-icon" aria-hidden="true">📄</span>
        <span class="attach-chip-meta">
          <span class="attach-chip-name">${escapeHtml(item.file.name)}</span>
          <span class="attach-chip-size">${formatSize(item.file.size)}</span>
        </span>
        ${removeBtn}
      </div>`;
    })
    .join("");
  return `<div class="attach-strip" data-role="attach-strip">${chips}</div>`;
}

/** Renders persisted attachments inside a user message bubble. */
export function renderMessageAttachments(attachments: MessageAttachment[] | undefined): string {
  if (!attachments?.length) {
    return "";
  }
  const chips = attachments
    .map((att) => {
      if (att.kind === "image" && att.previewDataUrl) {
        return `<a class="msg-attach msg-attach-image" href="${escapeHtml(att.previewDataUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(att.name)}">
          <img src="${escapeHtml(att.previewDataUrl)}" alt="${escapeHtml(att.name)}" />
        </a>`;
      }
      return `<div class="msg-attach msg-attach-file" title="${escapeHtml(att.name)}">
        <span class="msg-attach-name">${escapeHtml(att.name)}</span>
        <span class="msg-attach-size">${formatSize(att.size)}</span>
      </div>`;
    })
    .join("");
  return `<div class="msg-attach-row">${chips}</div>`;
}
