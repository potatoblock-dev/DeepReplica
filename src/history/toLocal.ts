import type {
  ServerToolCall,
  ServerToolSource,
  ServerToolStep,
} from "../api/streamChat";
import type {
  ChatMessage,
  Conversation,
  MessageAttachment,
} from "../store/conversations";
import {
  type ArchiveMessage,
  type FileEntry,
  type Fragment,
  type SessionFile,
} from "./format";

export type LocalImport = {
  conversation: Conversation;
};

const DOCUMENT_EXT = new Set(["pdf", "doc", "docx", "ppt", "pptx"]);

/** Returns the lowercase extension without the dot, or an empty string. */
function fileExt(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

/** Guesses a MIME type from the file name; images are refined from the bytes. */
function guessMime(name: string, isImage: boolean): string {
  if (isImage) {
    return "";
  }
  const ext = fileExt(name);
  if (ext === "pdf") {
    return "application/pdf";
  }
  if (ext === "docx") {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (ext === "pptx") {
    return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  }
  if (ext === "doc") {
    return "application/msword";
  }
  if (ext === "ppt") {
    return "application/vnd.ms-powerpoint";
  }
  return "text/plain";
}

/** Maps an archive file entry onto DR attachment metadata. */
function toAttachment(entry: FileEntry, imagesByPath: Map<string, string>): MessageAttachment {
  const isImage = entry.is_image;
  const kind = isImage ? "image" : DOCUMENT_EXT.has(fileExt(entry.file_name)) ? "document" : "text";
  const localId =
    isImage && entry.export_path ? imagesByPath.get(entry.export_path.normalize("NFC")) : undefined;
  return {
    id: entry.id,
    name: entry.file_name,
    mime: guessMime(entry.file_name, isImage),
    size: entry.file_size,
    kind,
    purpose: kind === "document" ? "text_recognition" : "user_data",
    ...(localId ? { localFileId: localId } : {}),
  };
}

/** Joins every fragment of one type; used for request and response bodies. */
function joinContent(fragments: Fragment[], type: "REQUEST" | "RESPONSE" | "TEMPLATE_RESPONSE"): string {
  return fragments
    .map((fragment) => (fragment.type === type ? fragment.content : ""))
    .join("");
}

/** Maps the archive's tool status onto the live stream vocabulary. */
function callStatus(status: string | undefined): string {
  if (status === "FAILED") {
    return "failed";
  }
  return status === "FINISHED" ? "completed" : "running";
}

/** Builds one live-style tool call from an archive tool fragment. */
function toolCall(
  index: number,
  messageId: string,
  fragment: Extract<
    Fragment,
    { type: "TOOL_SEARCH" | "TOOL_OPEN" | "TOOL_FIND" | "READ_LINK" }
  >,
): ServerToolCall | null {
  const id = `history-${messageId}-${index}`;
  switch (fragment.type) {
    case "TOOL_SEARCH": {
      const sources: ServerToolSource[] = fragment.results.map((result) => ({
        url: result.url,
        title: result.title,
        snippet: result.snippet,
        site_name: result.site_name ?? undefined,
        site_icon: result.site_icon ?? undefined,
        published_at: result.published_at,
      }));
      return {
        index,
        id,
        type: "server_tool_use",
        kind: "search",
        action: { type: "search", queries: fragment.queries },
        status: callStatus(fragment.status),
        sources,
      };
    }
    case "TOOL_OPEN": {
      const url = fragment.url ?? "";
      if (!url) {
        return null;
      }
      return {
        index,
        id,
        type: "server_tool_use",
        kind: "deep_search",
        action: { type: "open_page", url },
        status: callStatus(fragment.status),
        page: {
          url,
          title: fragment.title ?? undefined,
          published_at: fragment.published_at,
        },
      };
    }
    case "TOOL_FIND":
      return {
        index,
        id,
        type: "server_tool_use",
        kind: "deep_search",
        action: { type: "find_in_page", url: "", pattern: fragment.pattern ?? "" },
        status: callStatus(fragment.status),
      };
    case "READ_LINK": {
      const first = fragment.results[0];
      if (!first) {
        return null;
      }
      const url = first.url ?? "";
      return {
        index,
        id,
        type: "server_tool_use",
        kind: "read_link",
        action: { type: "read_link", url },
        status: "completed",
        ...(first.signature ? { signature: first.signature } : {}),
        page: { url, title: first.title ?? undefined },
      };
    }
  }
}

/** Collects every tool fragment into a single live-style step. */
function toToolSteps(fragments: Fragment[], messageId: string): ServerToolStep[] {
  const calls: ServerToolCall[] = [];
  for (const fragment of fragments) {
    if (
      fragment.type !== "TOOL_SEARCH" &&
      fragment.type !== "TOOL_OPEN" &&
      fragment.type !== "TOOL_FIND" &&
      fragment.type !== "READ_LINK"
    ) {
      continue;
    }
    const call = toolCall(calls.length, messageId, fragment);
    if (call) {
      calls.push(call);
    }
  }
  return calls.length > 0 ? [{ index: 0, calls }] : [];
}

/** Converts one archive message; the caller validates parent ordering. */
function toMessage(
  sessionId: string,
  message: ArchiveMessage,
  imagesByPath: Map<string, string>,
): ChatMessage {
  const id = `${sessionId}:${message.id}`;
  const parentId = message.parent_id === null ? null : `${sessionId}:${message.parent_id}`;
  const createdAt = Date.parse(message.inserted_at);
  const base = { id, parentId, createdAt };

  if (message.role === "USER") {
    const attachments = message.fragments
      .flatMap((fragment) => (fragment.type === "FILE" ? fragment.files : []))
      .map((entry) => toAttachment(entry, imagesByPath));
    return {
      ...base,
      role: "user",
      content: joinContent(message.fragments, "REQUEST"),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  }

  const refused = message.status === "CONTENT_FILTER";
  const failed =
    message.status === "FAILED" ||
    message.status === "TIMEOUT" ||
    message.status === "CONTEXT_LENGTH_EXCEEDED";
  const think = message.fragments.find((fragment) => fragment.type === "THINK");
  const content = refused
    ? joinContent(message.fragments, "TEMPLATE_RESPONSE")
    : `${joinContent(message.fragments, "RESPONSE")}${joinContent(message.fragments, "TEMPLATE_RESPONSE")}`;
  const elapsed = think?.type === "THINK" ? think.elapsed_secs : null;
  const reasoningEndedAt = elapsed === null ? undefined : createdAt;
  const reasoningStartedAt =
    elapsed === null ? undefined : createdAt - Math.round(elapsed * 1000);
  return {
    ...base,
    role: "assistant",
    content,
    ...(refused ? {} : think?.type === "THINK" ? { reasoningContent: think.content } : {}),
    ...(reasoningStartedAt !== undefined ? { reasoningStartedAt } : {}),
    ...(reasoningEndedAt !== undefined ? { reasoningEndedAt } : {}),
    ...(() => {
      const steps = toToolSteps(message.fragments, id);
      return steps.length > 0 ? { serverToolCalls: steps } : {};
    })(),
    ...(refused || failed ? { template: true } : {}),
    ...(message.status === "INCOMPLETE" || message.status === "WIP" ? { interrupted: true } : {}),
  };
}

/** Picks the newest child of `id` so the displayed branch stays complete. */
function deepestById(byId: Map<number, ArchiveMessage>, id: number): number {
  let current = id;
  const seen = new Set<number>();
  for (;;) {
    if (seen.has(current)) {
      return current;
    }
    seen.add(current);
    let next: number | null = null;
    for (const message of byId.values()) {
      if (message.parent_id !== current) {
        continue;
      }
      if (next === null || message.id > next) {
        next = message.id;
      }
    }
    if (next === null) {
      return current;
    }
    current = next;
  }
}

/**
 * Converts one v3 session into a DR conversation.
 * `imagesByPath` maps archive image entries to the attachment ids that own them.
 */
export function toLocalSession(
  file: SessionFile,
  imagesByPath: Map<string, string>,
): LocalImport {
  const sorted = [...file.messages].sort((a, b) => a.id - b.id);
  const byId = new Map<number, ArchiveMessage>();
  const messages: ChatMessage[] = [];
  for (const message of sorted) {
    if (byId.has(message.id)) {
      throw new Error("归档中的消息 id 重复");
    }
    if (message.parent_id !== null) {
      const parent = byId.get(message.parent_id);
      if (!parent) {
        throw new Error("归档中的消息树缺少父消息");
      }
    }
    const converted = toMessage(file.id, message, imagesByPath);
    byId.set(message.id, message);
    messages.push(converted);
  }

  const current =
    file.current_message_id !== null && byId.has(file.current_message_id)
      ? file.current_message_id
      : messages.length > 0
        ? sorted[sorted.length - 1].id
        : null;
  const leafNumeric = current === null ? null : deepestById(byId, current);

  const conversation: Conversation = {
    id: file.id,
    title: file.title?.trim() || "新对话",
    titleSource: file.title?.trim() ? "api" : "default",
    activeLeafId: leafNumeric === null ? null : `${file.id}:${leafNumeric}`,
    createdAt: Date.parse(file.inserted_at),
    updatedAt: Date.parse(file.updated_at),
    messages,
  };
  return { conversation };
}
