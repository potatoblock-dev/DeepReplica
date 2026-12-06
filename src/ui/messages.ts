import {
  listSiblings,
  type ChatMessage,
  type Conversation,
} from "../store/conversations";
import { renderMessageAttachments } from "./attachments";
import { escapeHtml } from "./escape";
import { copyIconSvg, regenerateIconSvg } from "./icons";
import { renderAnnotatedContent, renderThinkingBlock } from "./thinking";

/** Branch switcher ◀ n/m ▶ when the message has siblings. */
export function renderBranchSwitcher(
  conversation: Conversation,
  message: ChatMessage,
  streaming: boolean,
): string {
  const siblings = listSiblings(conversation, message.id);
  if (siblings.length < 2) {
    return "";
  }
  const index = siblings.findIndex((s) => s.id === message.id);
  const n = index >= 0 ? index + 1 : 1;
  const disabled = streaming ? "disabled" : "";
  const prevId = index > 0 ? siblings[index - 1].id : "";
  const nextId = index >= 0 && index < siblings.length - 1 ? siblings[index + 1].id : "";
  return `<div class="branch-switch" data-role="branch-switch">
      <button type="button" class="branch-btn" data-action="branch-prev" data-id="${message.id}" data-target="${prevId}" ${disabled || !prevId ? "disabled" : ""} aria-label="上一分支">◀</button>
      <span class="branch-meta">${n} / ${siblings.length}</span>
      <button type="button" class="branch-btn" data-action="branch-next" data-id="${message.id}" data-target="${nextId}" ${disabled || !nextId ? "disabled" : ""} aria-label="下一分支">▶</button>
    </div>`;
}

/** Action row under a user bubble (edit). */
export function renderUserActions(message: ChatMessage, streaming: boolean): string {
  if (streaming) {
    return "";
  }
  return `<div class="message-actions">
      <button type="button" class="msg-action" data-action="edit-user" data-id="${message.id}">编辑</button>
    </div>`;
}

/** Action row under an assistant bubble (copy / regenerate / continue). */
export function renderAssistantActions(
  conversation: Conversation,
  message: ChatMessage,
  isLastOnPath: boolean,
  streaming: boolean,
): string {
  if (streaming) {
    return "";
  }
  const copyBtn = message.content.trim()
    ? `<button type="button" class="msg-action" data-action="copy-message" data-id="${message.id}">${copyIconSvg()}<span class="msg-action-label">复制</span></button>`
    : "";
  if (!isLastOnPath) {
    return copyBtn ? `<div class="message-actions">${copyBtn}</div>` : "";
  }
  const hasTools = Boolean(message.serverToolCalls?.some((s) => s.calls?.length));
  const canContinue =
    Boolean(message.interrupted) && Boolean(message.content.trim()) && !hasTools;
  return `<div class="message-actions">
      ${copyBtn}
      <button type="button" class="msg-action" data-action="regenerate" data-id="${message.id}">${regenerateIconSvg()}<span class="msg-action-label">重新生成</span></button>
      ${
        canContinue
          ? `<button type="button" class="msg-action" data-action="continue" data-id="${message.id}">继续生成</button>`
          : ""
      }
    </div>`;
}

/** Renders one message on the active path (user or assistant). */
export function renderPathMessage(
  conversation: Conversation,
  message: ChatMessage,
  index: number,
  path: ChatMessage[],
  opts: {
    streaming: boolean;
    editingMessageId: string | null;
    thinkingOpen: Map<string, boolean>;
  },
): string {
  const isLast = index === path.length - 1;
  const branch = renderBranchSwitcher(conversation, message, opts.streaming);

  if (message.role === "user") {
    const attachHtml = renderMessageAttachments(message.attachments);
    if (opts.editingMessageId === message.id) {
      return `<article class="message user editing" data-message-id="${message.id}">
          ${branch}
          ${attachHtml}
          <textarea class="edit-user-input" data-role="edit-user-input" data-id="${message.id}" rows="3">${escapeHtml(message.content)}</textarea>
          <div class="message-actions">
            <button type="button" class="msg-action primary" data-action="save-edit-user" data-id="${message.id}">保存并发送</button>
            <button type="button" class="msg-action" data-action="cancel-edit-user">取消</button>
          </div>
        </article>`;
    }
    const textHtml = message.content.trim()
      ? `<div class="user-text">${escapeHtml(message.content)}</div>`
      : "";
    return `<article class="message user" data-message-id="${message.id}">
        ${branch}
        ${attachHtml}
        ${textHtml}
        ${renderUserActions(message, opts.streaming)}
      </article>`;
  }

  const streamingThis = opts.streaming && isLast && message.role === "assistant";
  const expanded = opts.thinkingOpen.has(message.id)
    ? opts.thinkingOpen.get(message.id)!
    : true;
  const thinking = renderThinkingBlock({
    reasoningContent: message.reasoningContent,
    serverToolCalls: message.serverToolCalls,
    reasoningStartedAt: message.reasoningStartedAt,
    reasoningEndedAt: message.reasoningEndedAt,
    streaming: streamingThis,
    expanded,
  });
  const bodyHtml = renderAnnotatedContent(
    message.content || (streamingThis ? "…" : ""),
    message.annotations,
    message.serverToolCalls,
  );
  return `<article class="message assistant" data-message-id="${message.id}">
      ${branch}
      ${thinking}
      <div class="body">${bodyHtml}</div>
      ${renderAssistantActions(conversation, message, isLast, opts.streaming)}
    </article>`;
}
