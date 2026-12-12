/**
 * DeepSeek history archive types (`deepseek_data-*.zip`, export_format_version 3).
 * Shared by chat.deepseek.com and the official chat-demo, so one codec covers both.
 */

/** UTC RFC 3339 timestamp with a trailing Z and variable fractional precision. */
export type Iso8601Utc = string;

export const EXPORT_FORMAT_VERSION = 3;

/** `manifest.json`; must be the first archive entry. */
export type ArchiveManifest = {
  export_format_version: number;
};

/** One row of `chat_session_index.json`. */
export type SessionIndexEntry = {
  id: string;
  title: string | null;
  pinned: boolean;
  message_count: number;
  inserted_at: Iso8601Utc;
  updated_at: Iso8601Utc;
};

export type ArchiveRole = "USER" | "ASSISTANT";

export type ArchiveMessageStatus =
  | "WIP"
  | "FINISHED"
  | "CONTENT_FILTER"
  | "FAILED"
  | "INCOMPLETE"
  | "CONTEXT_LENGTH_EXCEEDED"
  | "TIMEOUT";

/** `chat_sessions/{session_id}.json`; the message tree branches via `parent_id`. */
export type SessionFile = {
  id: string;
  title: string | null;
  pinned: boolean;
  /** Message the user last viewed; linearizes the tree into the active branch. */
  current_message_id: number | null;
  inserted_at: Iso8601Utc;
  updated_at: Iso8601Utc;
  messages: ArchiveMessage[];
};

export type ArchiveMessage = {
  /** Per-session incrementing integer; a parent id is always smaller. */
  id: number;
  parent_id: number | null;
  role: ArchiveRole;
  status: ArchiveMessageStatus;
  thinking_enabled: boolean;
  search_enabled: boolean;
  /** Context tokens accumulated along the branch. */
  accumulated_token_usage: number;
  inserted_at: Iso8601Utc;
  /** Ordered content pieces. */
  fragments: Fragment[];
};

export type RequestFragment = { type: "REQUEST"; content: string };

/** Model answer with inline citation markers already stripped. */
export type ResponseFragment = { type: "RESPONSE"; content: string };

export type ThinkFragment = {
  type: "THINK";
  content: string;
  /** Thinking duration in seconds. */
  elapsed_secs: number | null;
};

/** Server template (overload, filter, length cap); must stay out of context. */
export type TemplateResponseFragment = { type: "TEMPLATE_RESPONSE"; content: string };

export type TipStyle = "INFO" | "WARNING" | "CAUTION";

export type TipFragment = { type: "TIP"; content: string; style: TipStyle };

export type ContentRiskFragment = { type: "CONTENT_RISK"; content: string; style: TipStyle };

export type PartialFileReadFragment = { type: "PARTIAL_FILE_READ"; ratio: number };

export type SearchStatus = "WIP" | "FINISHED" | "FAILED";

export type ArchiveSearchResult = {
  url: string;
  title: string;
  snippet: string;
  published_at: Iso8601Utc | null;
  site_name: string | null;
  site_icon?: string | null;
};

export type ToolSearchFragment = {
  type: "TOOL_SEARCH";
  queries: string[];
  results: ArchiveSearchResult[];
  status?: SearchStatus;
  stage_id?: number;
  group_id?: number;
};

export type ToolOpenStatus = "WIP" | "FINISHED" | "FAILED";

export type ToolOpenFragment = {
  type: "TOOL_OPEN";
  status: ToolOpenStatus;
  url: string | null;
  title: string | null;
  snippet?: string | null;
  site_name?: string | null;
  published_at: Iso8601Utc | null;
  stage_id?: number;
  group_id?: number;
};

export type ToolFindStatus = "WIP" | "FINISHED" | "NO_RESULT" | "FAILED";

export type ToolFindFragment = {
  type: "TOOL_FIND";
  status: ToolFindStatus;
  pattern?: string;
  stage_id?: number;
  group_id?: number;
};

/** Link reading result; `signature` lets the server restore the page body. */
export type ReadLinkResult = { url?: string; title?: string | null; signature: string };

export type ReadLinkFragment = { type: "READ_LINK"; results: ReadLinkResult[] };

export type FileEntry = {
  /** UUID without the `file-` prefix. */
  id: string;
  file_name: string;
  file_size: number;
  token_usage: number | null;
  inserted_at: Iso8601Utc;
  /** ZIP entry name for images, otherwise null. */
  export_path: string | null;
  is_image: boolean;
  width: number | null;
  height: number | null;
};

/** Non-image files carry metadata only. */
export type FileFragment = { type: "FILE"; files: FileEntry[] };

export type ImageSearchStatus = SearchStatus;

export type ArchiveImageSearchResult = {
  title: string;
  source_page_url: string;
  snippet: string;
  site_name: string | null;
  published_at: Iso8601Utc | null;
};

export type ToolImageSearchFragment = {
  type: "TOOL_IMAGE_SEARCH";
  status: ImageSearchStatus;
  image_indexes?: number[];
  results: ArchiveImageSearchResult[];
  stage_id?: number;
  group_id?: number;
};

export type Fragment =
  | RequestFragment
  | ResponseFragment
  | ThinkFragment
  | TemplateResponseFragment
  | TipFragment
  | ContentRiskFragment
  | PartialFileReadFragment
  | ToolSearchFragment
  | ToolOpenFragment
  | ToolFindFragment
  | ReadLinkFragment
  | FileFragment
  | ToolImageSearchFragment;

/** Archive paths shared by the writer and the reader. */
export const MANIFEST_PATH = "manifest.json";
export const INDEX_PATH = "chat_session_index.json";
export const USER_PATH = "user.json";

/** Returns the session id for `chat_sessions/{id}.json`, or null for any other path. */
export function parseSessionPath(path: string): string | null {
  const match = /^chat_sessions\/([^/]+)\.json$/.exec(path);
  if (!match) {
    return null;
  }
  const id = match[1];
  return id && id !== "." && id !== ".." ? id : null;
}

/** Returns the directory holding one session's original image files. */
export function sessionFilesDir(sessionId: string): string {
  return `chat_sessions/${sessionId}_files/`;
}
