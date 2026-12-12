import {
  EXPORT_FORMAT_VERSION,
  type ArchiveManifest,
  type ArchiveMessage,
  type ArchiveMessageStatus,
  type ArchiveRole,
  type ArchiveSearchResult,
  type FileEntry,
  type Fragment,
  type SessionFile,
  type SessionIndexEntry,
  type TipStyle,
} from "./format";

/**
 * Hand-written validation for export_format_version 3 archives.
 * Container and metadata errors abort the import; a single unreadable
 * fragment is dropped so one unknown content type cannot reject a session.
 */

const INCOMPLETE = "归档格式不完整或已损坏";

type Read<T> = (value: unknown) => T;

/** Throws the shared incomplete-archive error. */
function invalid(): never {
  throw new Error(INCOMPLETE);
}

/** Narrows to a plain JSON object. */
const record: Read<Record<string, unknown>> = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();

const str: Read<string> = (value) => (typeof value === "string" ? value : invalid());

const bool: Read<boolean> = (value) => (typeof value === "boolean" ? value : invalid());

const num: Read<number> = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : invalid();

/** Non-negative safe integer. */
const count: Read<number> = (value) =>
  Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : invalid();

/** Validates a UTC timestamp and returns the original text. */
const time: Read<string> = (value) => {
  if (typeof value !== "string") {
    return invalid();
  }
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/.exec(value);
  if (!match) {
    return invalid();
  }
  const milliseconds = `${match[1]}.${(match[2] ?? "").padEnd(3, "0").slice(0, 3)}Z`;
  const parsed = new Date(milliseconds);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === milliseconds
    ? value
    : invalid();
};

const nullable =
  <T>(read: Read<T>): Read<T | null> =>
  (value) =>
    value === null ? null : read(value);

const list =
  <T>(read: Read<T>): Read<T[]> =>
  (value) =>
    Array.isArray(value) ? value.map(read) : invalid();

const oneOf =
  <T extends string>(...values: T[]): Read<T> =>
  (value) =>
    values.includes(value as T) ? (value as T) : invalid();

/** Reads an optional field, applying the reader only when the key exists. */
function optional<T>(
  item: Record<string, unknown>,
  key: string,
  read: Read<T>,
): T | undefined {
  return key in item ? read(item[key]) : undefined;
}

/** Copies stage/group metadata when present (used by search tool fragments). */
function toolMetadata(item: Record<string, unknown>): {
  stage_id?: number;
  group_id?: number;
} {
  const stage = optional(item, "stage_id", count);
  const group = optional(item, "group_id", count);
  return {
    ...(stage === undefined ? {} : { stage_id: stage }),
    ...(group === undefined ? {} : { group_id: group }),
  };
}

const searchResult: Read<ArchiveSearchResult> = (value) => {
  const item = record(value);
  return {
    url: str(item.url),
    title: str(item.title),
    snippet: str(item.snippet),
    published_at: nullable(time)(item.published_at),
    site_name: nullable(str)(item.site_name),
    ...(("site_icon" in item) ? { site_icon: nullable(str)(item.site_icon) } : {}),
  };
};

const fileEntry: Read<FileEntry> = (value) => {
  const item = record(value);
  return {
    id: str(item.id),
    file_name: str(item.file_name),
    file_size: count(item.file_size),
    token_usage: nullable(count)(item.token_usage),
    inserted_at: time(item.inserted_at),
    export_path: nullable(str)(item.export_path),
    is_image: bool(item.is_image),
    width: nullable(count)(item.width),
    height: nullable(count)(item.height),
  };
};

const tipStyle = oneOf<TipStyle>("INFO", "WARNING", "CAUTION");
const searchStatus = oneOf<"WIP" | "FINISHED" | "FAILED">("WIP", "FINISHED", "FAILED");

/** Reads one known fragment, throwing when its shape is wrong. */
function readFragment(value: unknown): Fragment {
  const item = record(value);
  const type = str(item.type);
  switch (type) {
    case "REQUEST":
      return { type, content: str(item.content) };
    case "RESPONSE":
      return { type, content: str(item.content) };
    case "TEMPLATE_RESPONSE":
      return { type, content: str(item.content) };
    case "THINK":
      return {
        type,
        content: str(item.content),
        elapsed_secs: nullable(num)(item.elapsed_secs),
      };
    case "TIP":
      return { type, content: str(item.content), style: tipStyle(item.style) };
    case "CONTENT_RISK":
      return { type, content: str(item.content), style: tipStyle(item.style) };
    case "PARTIAL_FILE_READ": {
      const ratio = num(item.ratio);
      return { type, ratio: ratio >= 0 && ratio <= 100 ? ratio : invalid() };
    }
    case "TOOL_SEARCH":
      return {
        type,
        queries: list(str)(item.queries),
        results: list(searchResult)(item.results),
        ...(() => {
          const status = optional(item, "status", searchStatus);
          return status === undefined ? {} : { status };
        })(),
        ...toolMetadata(item),
      };
    case "TOOL_OPEN":
      return {
        type,
        status: searchStatus(item.status),
        url: nullable(str)(item.url),
        title: nullable(str)(item.title),
        published_at: nullable(time)(item.published_at),
        ...(() => {
          const snippet = optional(item, "snippet", nullable(str));
          const siteName = optional(item, "site_name", nullable(str));
          return {
            ...(snippet === undefined ? {} : { snippet }),
            ...(siteName === undefined ? {} : { site_name: siteName }),
          };
        })(),
        ...toolMetadata(item),
      };
    case "TOOL_FIND":
      return {
        type,
        status: oneOf<"WIP" | "FINISHED" | "NO_RESULT" | "FAILED">(
          "WIP",
          "FINISHED",
          "NO_RESULT",
          "FAILED",
        )(item.status),
        ...(() => {
          const pattern = optional(item, "pattern", str);
          return pattern === undefined ? {} : { pattern };
        })(),
        ...toolMetadata(item),
      };
    case "READ_LINK":
      return {
        type,
        results: list((result) => {
          const entry = record(result);
          return {
            signature: str(entry.signature),
            ...(() => {
              const url = optional(entry, "url", str);
              const title = optional(entry, "title", nullable(str));
              return {
                ...(url === undefined ? {} : { url }),
                ...(title === undefined ? {} : { title }),
              };
            })(),
          };
        })(item.results),
      };
    case "FILE":
      return { type, files: list(fileEntry)(item.files) };
    case "TOOL_IMAGE_SEARCH":
      return {
        type,
        status: searchStatus(item.status),
        results: list((result) => {
          const entry = record(result);
          return {
            title: str(entry.title),
            source_page_url: str(entry.source_page_url),
            snippet: str(entry.snippet),
            site_name: nullable(str)(entry.site_name),
            published_at: nullable(time)(entry.published_at),
          };
        })(item.results),
        ...(() => {
          const indexes = optional(item, "image_indexes", list(count));
          return indexes === undefined ? {} : { image_indexes: indexes };
        })(),
        ...toolMetadata(item),
      };
    default:
      return invalid();
  }
}

const messageStatus = oneOf<ArchiveMessageStatus>(
  "WIP",
  "FINISHED",
  "CONTENT_FILTER",
  "FAILED",
  "INCOMPLETE",
  "CONTEXT_LENGTH_EXCEEDED",
  "TIMEOUT",
);

const archiveRole = oneOf<ArchiveRole>("USER", "ASSISTANT");

/** Keeps unknown or malformed fragments out while preserving the rest. */
function readFragmentList(value: unknown): Fragment[] {
  const raw = list<unknown>((entry) => entry)(value);
  const out: Fragment[] = [];
  for (const entry of raw) {
    try {
      out.push(readFragment(entry));
    } catch {
      // Unmapped fragment types are expected across exporter revisions.
    }
  }
  return out;
}

const message: Read<ArchiveMessage> = (value) => {
  const item = record(value);
  return {
    id: count(item.id),
    parent_id: nullable(count)(item.parent_id),
    role: archiveRole(item.role),
    status: messageStatus(item.status),
    thinking_enabled: bool(item.thinking_enabled),
    search_enabled: bool(item.search_enabled),
    accumulated_token_usage: count(item.accumulated_token_usage),
    inserted_at: time(item.inserted_at),
    fragments: readFragmentList(item.fragments),
  };
};

/** Session ids become archive entry names, so path separators are rejected. */
const sessionId: Read<string> = (value) => {
  const id = str(value);
  return id && !/[/\\]/.test(id) && id !== "." && id !== ".." ? id : invalid();
};

/** Validates `manifest.json` and the supported format version. */
export function checkManifest(value: unknown): ArchiveManifest {
  const version = record(value).export_format_version;
  if (typeof version !== "number") {
    return invalid();
  }
  if (version > EXPORT_FORMAT_VERSION) {
    throw new Error("该归档由更新版本的 DeepSeek 导出，暂不支持");
  }
  if (version !== EXPORT_FORMAT_VERSION) {
    throw new Error(`暂不支持版本 ${version} 的归档，请导出最新格式`);
  }
  return { export_format_version: version };
}

/** Validates `chat_session_index.json`; `pinned` is not used by this client. */
export function readSessionIndex(value: unknown): SessionIndexEntry[] {
  return list((entry) => {
    const item = record(entry);
    return {
      id: sessionId(item.id),
      title: optional(item, "title", nullable(str)) ?? null,
      pinned: false,
      message_count: optional(item, "message_count", count) ?? 0,
      inserted_at: time(item.inserted_at),
      updated_at: optional(item, "updated_at", time) ?? time(item.inserted_at),
    };
  })(value);
}

/** Validates one `chat_sessions/{id}.json` container and its message tree. */
export function readSessionFile(value: unknown): SessionFile {
  const item = record(value);
  const insertedAt = time(item.inserted_at);
  return {
    id: sessionId(item.id),
    title: nullable(str)(item.title),
    pinned: false,
    current_message_id: optional(item, "current_message_id", nullable(count)) ?? null,
    inserted_at: insertedAt,
    updated_at: optional(item, "updated_at", time) ?? insertedAt,
    messages: list(message)(item.messages),
  };
}
