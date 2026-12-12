import type {
  ServerToolCall,
  ServerToolStep,
} from "../api/streamChat";
import type { ChatMessage, Conversation, MessageAttachment } from "../store/conversations";
import {
  EXPORT_FORMAT_VERSION,
  sessionFilesDir,
  type ArchiveMessage,
  type ArchiveSearchResult,
  type FileEntry,
  type Fragment,
  type SessionFile,
  type SessionIndexEntry,
  type ToolFindStatus,
  type ToolOpenStatus,
} from "./format";
import { dataUrlToBytes } from "./zip";

export type ArchiveImageEntry = {
  /** ZIP entry path under `chat_sessions/{id}_files/`. */
  path: string;
  bytes: Uint8Array;
};

export type BuiltSession = {
  file: SessionFile;
  images: ArchiveImageEntry[];
};

/** `2026-12-09T14:00:00.000Z` */
export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Orders messages so every parent is written before its children. */
function orderForExport(messages: ChatMessage[]): ChatMessage[] {
  const ids = new Set(messages.map((m) => m.id));
  const children = new Map<string, ChatMessage[]>();
  const roots: ChatMessage[] = [];
  for (const message of messages) {
    const parent =
      message.parentId && ids.has(message.parentId) ? message.parentId : null;
    if (!parent) {
      roots.push(message);
      continue;
    }
    const bucket = children.get(parent);
    if (bucket) {
      bucket.push(message);
    } else {
      children.set(parent, [message]);
    }
  }
  const ordered: ChatMessage[] = [];
  const seen = new Set<string>();
  /** Depth-first walk that keeps sibling order stable. */
  const visit = (message: ChatMessage): void => {
    if (seen.has(message.id)) {
      return;
    }
    seen.add(message.id);
    ordered.push(message);
    for (const child of children.get(message.id) ?? []) {
      visit(child);
    }
  };
  for (const root of roots) {
    visit(root);
  }
  // Cycles or orphaned parents should not drop messages from the archive.
  for (const message of messages) {
    visit(message);
  }
  return ordered;
}

/** Maps a stream status onto the archive's tool status vocabulary. */
function toolStatus(value: string | undefined): ToolOpenStatus {
  if (value === "failed") {
    return "FAILED";
  }
  return value === "completed" ? "FINISHED" : "WIP";
}

/** Maps a page-find status; completed searches report FINISHED. */
function findStatus(value: string | undefined): ToolFindStatus {
  if (value === "failed") {
    return "FAILED";
  }
  return value === "completed" ? "FINISHED" : "WIP";
}

/** Converts one live tool call into archive fragments. */
function callToFragments(call: ServerToolCall): Fragment[] {
  const actionType = call.action?.type || call.kind;
  if (actionType === "search" || call.kind === "search") {
    const results: ArchiveSearchResult[] = (call.sources ?? []).map((source) => ({
      url: source.url,
      title: source.title ?? source.url,
      snippet: source.snippet ?? "",
      published_at: source.published_at ?? null,
      site_name: source.site_name ?? null,
      ...(source.site_icon ? { site_icon: source.site_icon } : {}),
    }));
    return [
      {
        type: "TOOL_SEARCH",
        queries: call.action?.queries ?? [],
        results,
        status: call.status === "failed" ? "FAILED" : call.status === "completed" ? "FINISHED" : "WIP",
      },
    ];
  }
  if (actionType === "open_page") {
    return [
      {
        type: "TOOL_OPEN",
        status: toolStatus(call.status),
        url: call.page?.url ?? call.action?.url ?? null,
        title: call.page?.title ?? null,
        published_at: call.page?.published_at ?? null,
      },
    ];
  }
  if (actionType === "find_in_page") {
    return [
      {
        type: "TOOL_FIND",
        status: findStatus(call.status),
        ...(call.action?.pattern ? { pattern: call.action.pattern } : {}),
      },
    ];
  }
  if (actionType === "read_link" || call.kind === "read_link") {
    const url = call.page?.url ?? call.action?.url ?? "";
    const signature = call.signature ?? "";
    if (!url && !signature) {
      return [];
    }
    return [
      {
        type: "READ_LINK",
        results: [{ ...(url ? { url } : {}), title: call.page?.title ?? null, signature }],
      },
    ];
  }
  return [];
}

/** Flattens persisted tool steps into archive fragments in call order. */
function toolFragments(steps: ServerToolStep[] | undefined): Fragment[] {
  if (!steps?.length) {
    return [];
  }
  return steps.flatMap((step) => step.calls.flatMap(callToFragments));
}

/** True when a tool step list contains any web search call. */
function hasSearchCall(steps: ServerToolStep[] | undefined): boolean {
  return Boolean(
    steps?.some((step) =>
      step.calls.some((call) => (call.action?.type || call.kind) === "search"),
    ),
  );
}

/** Builds the FILE fragment for a user turn, plus any image bytes to export. */
function fileFragment(
  sessionId: string,
  message: ChatMessage,
): { fragment: Fragment | null; images: ArchiveImageEntry[] } {
  const attachments = message.attachments ?? [];
  if (attachments.length === 0) {
    return { fragment: null, images: [] };
  }
  const images: ArchiveImageEntry[] = [];
  const files: FileEntry[] = attachments.map((attachment: MessageAttachment) => {
    const isImage = attachment.kind === "image";
    let exportPath: string | null = null;
    if (isImage && attachment.previewDataUrl) {
      const bytes = dataUrlToBytes(attachment.previewDataUrl);
      if (bytes) {
        const name = `${attachment.id}_${sanitizeFileName(attachment.name)}`;
        exportPath = `${sessionFilesDir(sessionId)}${name}`;
        images.push({ path: exportPath, bytes });
      }
    }
    return {
      id: attachment.id,
      file_name: attachment.name,
      file_size: attachment.size,
      token_usage: null,
      inserted_at: toIso(message.createdAt),
      export_path: exportPath,
      is_image: isImage,
      width: null,
      height: null,
    };
  });
  return { fragment: { type: "FILE", files }, images };
}

/** Strips path separators and normalizes so ZIP entry names round-trip on read. */
function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[/\\]/g, "_").replace(/^\.+/, "_") || "file";
  return cleaned.normalize("NFC");
}

/** Converts one user message into archive form. */
function userFragments(
  sessionId: string,
  message: ChatMessage,
): { fragments: Fragment[]; images: ArchiveImageEntry[] } {
  const fragments: Fragment[] = [];
  if (message.content.trim()) {
    fragments.push({ type: "REQUEST", content: message.content });
  } else if (message.attachments?.length) {
    // Keep the turn non-empty even for attachment-only sends.
    fragments.push({ type: "REQUEST", content: "" });
  }
  const file = fileFragment(sessionId, message);
  if (file.fragment) {
    fragments.push(file.fragment);
  }
  return { fragments, images: file.images };
}

/** Converts one assistant message into archive form. */
function assistantFragments(message: ChatMessage): Fragment[] {
  const fragments: Fragment[] = [];
  if (message.reasoningContent) {
    const elapsed =
      message.reasoningStartedAt && message.reasoningEndedAt
        ? Math.max(0, (message.reasoningEndedAt - message.reasoningStartedAt) / 1000)
        : null;
    fragments.push({
      type: "THINK",
      content: message.reasoningContent,
      elapsed_secs: elapsed,
    });
  }
  fragments.push(...toolFragments(message.serverToolCalls));
  if (message.content) {
    fragments.push(
      message.template
        ? { type: "TEMPLATE_RESPONSE", content: message.content }
        : { type: "RESPONSE", content: message.content },
    );
  }
  return fragments;
}

/** Converts one conversation into a v3 session file plus its image entries. */
export function toSessionFile(conversation: Conversation): BuiltSession {
  const ordered = orderForExport(conversation.messages);
  const numeric = new Map<string, number>();
  ordered.forEach((message, index) => numeric.set(message.id, index));

  const images: ArchiveImageEntry[] = [];
  const messages: ArchiveMessage[] = ordered.map((message, index) => {
    const converted =
      message.role === "user"
        ? userFragments(conversation.id, message)
        : { fragments: assistantFragments(message), images: [] };
    images.push(...converted.images);
    const parentNumeric =
      message.parentId && numeric.has(message.parentId)
        ? numeric.get(message.parentId) ?? null
        : null;
    return {
      id: index,
      parent_id: parentNumeric,
      role: message.role === "user" ? "USER" : "ASSISTANT",
      status: message.template ? "FAILED" : message.interrupted ? "INCOMPLETE" : "FINISHED",
      thinking_enabled: Boolean(message.reasoningContent || message.serverToolCalls?.length),
      search_enabled: hasSearchCall(message.serverToolCalls),
      accumulated_token_usage: 0,
      inserted_at: toIso(message.createdAt),
      fragments: converted.fragments,
    };
  });

  const currentId =
    conversation.activeLeafId && numeric.has(conversation.activeLeafId)
      ? numeric.get(conversation.activeLeafId) ?? null
      : messages.length > 0
        ? messages[messages.length - 1].id
        : null;

  const file: SessionFile = {
    id: conversation.id,
    title: conversation.titleSource === "default" ? null : conversation.title,
    pinned: false,
    current_message_id: currentId,
    inserted_at: toIso(conversation.createdAt),
    updated_at: toIso(conversation.updatedAt),
    messages,
  };
  return { file, images };
}

/** Builds the session index row from an already-converted session file. */
export function toIndexEntry(file: SessionFile): SessionIndexEntry {
  return {
    id: file.id,
    title: file.title,
    pinned: false,
    message_count: file.messages.length,
    inserted_at: file.inserted_at,
    updated_at: file.updated_at,
  };
}

/** Manifest payload, always the first ZIP entry. */
export function manifestJson(): string {
  return JSON.stringify({ export_format_version: EXPORT_FORMAT_VERSION });
}
