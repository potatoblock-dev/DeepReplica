import { uploadFile } from "../api/files";
import {
  streamChat,
  type ContentAnnotation,
  type ServerToolCall,
  type ServerToolStep,
  type StreamChatMessage,
  type StreamContentPart,
} from "../api/streamChat";
import {
  appendChildMessage,
  appendMessage,
  applyApiTitle,
  createConversation,
  findMessage,
  getActivePath,
  getConversation,
  patchAttachmentFileId,
  setActiveLeaf,
  updateAssistant,
  type ChatMessage,
  type Conversation,
  type MessageAttachment,
} from "../store/conversations";
import { normalizeTemperature } from "../store/settings";
import { getFileBlob } from "../store/files";
import { recordUsage } from "../store/usageLedger";
import type { StreamBridge, StreamHost } from "./appTypes";
import {
  buildImagePreviewDataUrl,
  revokePendingPreviews,
  type PendingAttachment,
} from "./attachments";
import { mountMermaid } from "./mermaidMount";
import {
  flattenToolCalls,
  renderAnnotatedContent,
  renderThinkingBlock,
  upsertLiveCall,
} from "./thinking";
import { loadApiKey } from "../vault/keyVault";

type StreamRunOptions = {
  conversationId: string;
  assistantId: string;
  mode: "fresh" | "prefix";
  statusLabel: string;
  seedContent: string;
  seedReasoning: string;
  seedReasoningStartedAt?: number;
  seedAnnotations?: ContentAnnotation[];
  seedServerToolCalls?: ServerToolStep[];
};

type PaintPayload = {
  conversationId: string;
  assistantId: string;
  content: string;
  reasoning: string;
  reasoningStartedAt?: number;
  reasoningEndedAt?: number;
  liveCalls?: ServerToolCall[];
  serverToolCalls?: ServerToolStep[];
  annotations?: ContentAnnotation[];
};

/** Creates send/regenerate/continue/edit stream entry points bound to a mount host. */
export function createStreamBridge(host: StreamHost): StreamBridge {
  /** True when a user message carries text and/or uploaded attachments. */
  function userHasPayload(m: ChatMessage): boolean {
    return Boolean(m.content.trim()) || Boolean(m.attachments?.length);
  }

  /** Maps an active-path ChatMessage to a StreamChatMessage row. */
  function toStreamMessage(m: ChatMessage, prefix = false): StreamChatMessage {
    if (m.role === "user") {
      if (m.attachments?.length) {
        const parts: StreamContentPart[] = [];
        if (m.content.trim()) {
          parts.push({ type: "text", text: m.content });
        }
        for (const att of m.attachments) {
          // Imported attachments without a Files API id were never re-uploaded.
          if (!att.fileId) {
            continue;
          }
          parts.push({ type: "file", file_id: att.fileId });
        }
        if (parts.length > 0) {
          return { role: "user", content: parts };
        }
      }
      return { role: "user", content: m.content };
    }
    const row: StreamChatMessage = {
      role: "assistant",
      content: m.content,
    };
    if (m.reasoningContent) {
      row.reasoning_content = m.reasoningContent;
    }
    if (m.serverToolCalls?.length) {
      row.server_tool_calls = m.serverToolCalls;
    }
    if (prefix) {
      row.prefix = true;
    }
    return row;
  }

  /**
   * Builds API history from the active path.
   * `mode: "fresh"` omits the trailing empty assistant; `prefix` keeps it with prefix:true.
   */
  function buildHistory(
    conversation: Conversation,
    mode: "fresh" | "prefix",
  ): StreamChatMessage[] {
    const path = getActivePath(conversation).filter(
      (m) => (m.role === "user" || m.role === "assistant") && !m.template,
    );
    if (mode === "prefix") {
      return path
        .filter(
          (m, index) =>
            (m.role === "user" && userHasPayload(m)) ||
            m.content.trim().length > 0 ||
            m.serverToolCalls?.length ||
            index === path.length - 1,
        )
        .map((m, index, arr) => toStreamMessage(m, index === arr.length - 1 && m.role === "assistant"));
    }
    const withoutTrailingEmpty = path.slice(0, -1);
    return withoutTrailingEmpty
      .filter(
        (m) =>
          (m.role === "user" && userHasPayload(m)) ||
          m.content.trim().length > 0 ||
          m.serverToolCalls?.length,
      )
      .map((m) => toStreamMessage(m));
  }

  /** Uploads draft files and returns persisted attachment metadata. */
  async function uploadPendingAttachments(
    pending: PendingAttachment[],
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<MessageAttachment[]> {
    const uploaded: MessageAttachment[] = [];
    for (const item of pending) {
      const remote = await uploadFile({
        apiBase: host.state.settings.apiBase,
        apiKey,
        file: item.file,
        purpose: item.purpose,
        signal,
      });
      const previewDataUrl =
        item.kind === "image" ? await buildImagePreviewDataUrl(item.file) : undefined;
      uploaded.push({
        id: item.id,
        name: item.file.name,
        mime: item.file.type || "application/octet-stream",
        size: item.file.size,
        kind: item.kind,
        fileId: remote.id,
        purpose: item.purpose,
        previewDataUrl,
      });
    }
    return uploaded;
  }

  /** Puts the unsent prompt back into the composer after a failed send attempt. */
  function restorePromptDraft(prompt: string): void {
    if (!prompt) {
      return;
    }
    const textarea = host.root.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    if (!textarea) {
      return;
    }
    textarea.value = prompt;
    host.refreshContextUsagePanel(prompt);
  }

  /** Sends the composer text / attachments as a new user turn under the current leaf. */
  async function sendMessage(form: HTMLFormElement): Promise<void> {
    if (host.state.streaming) {
      return;
    }
    const textarea = form.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    const prompt = textarea?.value.trim() ?? "";
    const pending = [...host.state.pendingAttachments];
    if (!prompt && pending.length === 0) {
      return;
    }
    if (!host.requireApiKeyOrPrompt()) {
      return;
    }
    if (!host.state.activeId) {
      const created = await createConversation();
      host.state.activeId = created.id;
    }
    const conversationId = host.state.activeId;
    host.state.editingMessageId = null;
    if (textarea) {
      textarea.value = "";
    }

    let attachments: MessageAttachment[] | undefined;
    if (pending.length > 0) {
      host.state.status = "上传附件中…";
      host.state.error = "";
      host.state.streaming = true;
      host.render();
      const apiKey = await loadApiKey();
      if (!apiKey) {
        host.state.streaming = false;
        host.state.keyPresent = false;
        host.state.error = "无法读取 API key，请重新保存";
        host.render();
        restorePromptDraft(prompt);
        return;
      }
      const uploadController = new AbortController();
      host.setAbort(uploadController);
      try {
        attachments = await uploadPendingAttachments(pending, apiKey, uploadController.signal);
      } catch (err) {
        host.setAbort(null);
        host.state.streaming = false;
        if ((err as Error).name === "AbortError") {
          host.state.status = "已停止";
        } else {
          host.state.error = host.describeStreamError(
            err instanceof Error ? err.message : String(err),
          );
          host.state.status = "";
        }
        host.render();
        restorePromptDraft(prompt);
        return;
      }
      host.setAbort(null);
      // Clear the chips before revoking their object URLs: otherwise the draft
      // strip keeps pointing at dead blob URLs until the next repaint.
      host.state.pendingAttachments = [];
      host.render();
      revokePendingPreviews(pending);
    }

    await appendMessage(conversationId, {
      role: "user",
      content: prompt,
      attachments,
    });
    const assistantTurn = await appendMessage(conversationId, {
      role: "assistant",
      content: "",
      reasoningContent: "",
    });
    const assistantId = assistantTurn.activeLeafId ?? "";
    await runAssistantStream({
      conversationId,
      assistantId,
      mode: "fresh",
      statusLabel: "发送中…",
      seedContent: "",
      seedReasoning: "",
    });
  }

  /** Creates a sibling assistant under the same user and re-streams. */
  async function regenerateAssistant(assistantId: string): Promise<void> {
    if (host.state.streaming || !host.state.activeId) {
      return;
    }
    if (!host.requireApiKeyOrPrompt()) {
      return;
    }
    const conversation = await getConversation(host.state.activeId);
    if (!conversation) {
      return;
    }
    const target = findMessage(conversation, assistantId);
    if (!target || target.role !== "assistant") {
      return;
    }
    const conversationId = host.state.activeId;
    const next = await appendChildMessage(conversationId, target.parentId, {
      role: "assistant",
      content: "",
      reasoningContent: "",
    });
    const newId = next.activeLeafId ?? "";
    await runAssistantStream({
      conversationId,
      assistantId: newId,
      mode: "fresh",
      statusLabel: "重新生成…",
      seedContent: "",
      seedReasoning: "",
    });
  }

  /** Continues a stopped assistant reply via Chat Prefix Completion (beta). */
  async function continueAssistant(assistantId: string): Promise<void> {
    if (host.state.streaming || !host.state.activeId) {
      return;
    }
    if (!host.requireApiKeyOrPrompt()) {
      return;
    }
    const conversation = await getConversation(host.state.activeId);
    if (!conversation) {
      return;
    }
    const target = findMessage(conversation, assistantId);
    if (!target || target.role !== "assistant" || !target.content.trim()) {
      return;
    }
    if (target.serverToolCalls?.some((s) => s.calls?.length)) {
      host.state.error = "使用过联网工具的回复无法续写，请改用重新生成";
      host.render();
      return;
    }
    await setActiveLeaf(host.state.activeId, assistantId);
    await runAssistantStream({
      conversationId: host.state.activeId,
      assistantId,
      mode: "prefix",
      statusLabel: "继续生成…",
      seedContent: target.content,
      seedReasoning: target.reasoningContent ?? "",
      seedReasoningStartedAt: target.reasoningStartedAt,
      seedAnnotations: target.annotations,
      seedServerToolCalls: target.serverToolCalls,
    });
  }

  /** Edits a user message by forking a sibling user + new assistant, then streams. */
  async function editUserAndResend(messageId: string, content: string): Promise<void> {
    if (host.state.streaming || !host.state.activeId) {
      return;
    }
    if (!host.requireApiKeyOrPrompt()) {
      return;
    }
    const conversation = await getConversation(host.state.activeId);
    if (!conversation) {
      return;
    }
    const target = findMessage(conversation, messageId);
    if (!target || target.role !== "user") {
      return;
    }
    const nextContent = content.trim();
    const attachments = target.attachments;
    if (!nextContent && !attachments?.length) {
      return;
    }
    const conversationId = host.state.activeId;
    host.state.editingMessageId = null;
    await appendChildMessage(conversationId, target.parentId, {
      role: "user",
      content: nextContent,
      attachments,
    });
    const assistantTurn = await appendMessage(conversationId, {
      role: "assistant",
      content: "",
      reasoningContent: "",
    });
    const assistantId = assistantTurn.activeLeafId ?? "";
    await runAssistantStream({
      conversationId,
      assistantId,
      mode: "fresh",
      statusLabel: "发送中…",
      seedContent: "",
      seedReasoning: "",
    });
  }

  /** Uploads imported originals that lack a Files API id and persists the result. */
  async function ensureImportedUploads(
    conversation: Conversation,
    apiKey: string,
  ): Promise<number> {
    let failed = 0;
    for (const message of getActivePath(conversation)) {
      if (message.role !== "user" || !message.attachments?.length) {
        continue;
      }
      for (const attachment of message.attachments) {
        if (attachment.fileId || !attachment.localFileId) {
          continue;
        }
        const blob = await getFileBlob(attachment.localFileId);
        if (!blob) {
          failed += 1;
          continue;
        }
        try {
          const file = new File([blob], attachment.name, {
            type: attachment.mime || blob.type || "application/octet-stream",
          });
          const remote = await uploadFile({
            apiBase: host.state.settings.apiBase,
            apiKey,
            file,
            purpose: attachment.purpose,
          });
          attachment.fileId = remote.id;
          await patchAttachmentFileId(conversation.id, message.id, attachment.id, remote.id);
        } catch {
          failed += 1;
        }
      }
    }
    return failed;
  }

  /** Shared streaming loop for send / regenerate / continue / edit-resend. */
  async function runAssistantStream(opts: StreamRunOptions): Promise<void> {
    const { conversationId, assistantId, mode } = opts;
    host.state.error = "";
    host.state.status = opts.statusLabel;    host.state.streaming = true;
    if (assistantId) {
      host.thinkingOpen.set(assistantId, true);
    }
    await host.refreshList();
    host.render();

    const apiKey = await loadApiKey();
    if (!apiKey) {
      host.state.streaming = false;
      host.state.keyPresent = false;
      host.state.error = "无法读取 API key，请重新保存";
      host.render();
      return;
    }

    const conversation = await getConversation(conversationId);
    if (!conversation) {
      host.state.streaming = false;
      host.state.error = "对话不存在";
      host.render();
      return;
    }

    // Re-upload originals that arrived with an imported archive before building history.
    const skippedAttachments = await ensureImportedUploads(conversation, apiKey);

    const history = buildHistory(conversation, mode);
    const userTurns = getActivePath(conversation).filter((m) => m.role === "user").length;
    const enableTitle = conversation.titleSource === "default" && userTurns <= 1;

    const abortController = new AbortController();
    host.setAbort(abortController);
    let content = opts.seedContent;
    let reasoning = opts.seedReasoning;
    let reasoningStartedAt: number | undefined = opts.seedReasoningStartedAt;
    let reasoningEndedAt: number | undefined;
    let liveCalls: ServerToolCall[] = flattenToolCalls(opts.seedServerToolCalls);
    let serverToolCalls: ServerToolStep[] | undefined = opts.seedServerToolCalls;
    let annotations: ContentAnnotation[] | undefined = opts.seedAnnotations;
    let interrupted = false;

    try {
      await streamChat({
        apiBase: host.state.settings.apiBase,
        apiKey,
        thinkingEnabled: host.state.settings.thinkingEnabled,
        webToolsEnabled: mode === "prefix" ? false : host.state.settings.webSearchEnabled,
        enableTitle,
        prefixCompletion: mode === "prefix",
        // Official docs: temperature is not sent while thinking is enabled.
        temperature:
          host.state.settings.thinkingEnabled || host.state.settings.temperatureUseDefault
            ? undefined
            : normalizeTemperature(host.state.settings.temperature),
        messages: history,
        signal: abortController.signal,
        onReasoningDelta: (text) => {
          if (!reasoningStartedAt) {
            reasoningStartedAt = Date.now();
          }
          reasoning += text;
          persistAndPaint(conversationId, assistantId, {
            content,
            reasoning,
            reasoningStartedAt,
            liveCalls,
            serverToolCalls,
            annotations,
          });
        },
        onContentDelta: (text) => {
          content += text;
          persistAndPaint(conversationId, assistantId, {
            content,
            reasoning,
            reasoningStartedAt,
            liveCalls,
            serverToolCalls,
            annotations,
          });
        },
        onToolEvent: (event) => {
          if (event.call) {
            liveCalls = upsertLiveCall(liveCalls, event.call);
            persistAndPaint(conversationId, assistantId, {
              content,
              reasoning,
              reasoningStartedAt,
              liveCalls,
              serverToolCalls,
              annotations,
            });
          }
        },
        onServerToolCalls: (steps) => {
          serverToolCalls = steps;
          liveCalls = flattenToolCalls(steps);
          persistAndPaint(conversationId, assistantId, {
            content,
            reasoning,
            reasoningStartedAt,
            liveCalls,
            serverToolCalls,
            annotations,
          });
        },
        onAnnotations: (next) => {
          annotations = next;
          persistAndPaint(conversationId, assistantId, {
            content,
            reasoning,
            reasoningStartedAt,
            liveCalls,
            serverToolCalls,
            annotations,
          });
        },
        onTitle: (title) => {
          void applyApiTitle(conversationId, title).then(async () => {
            await host.refreshList();
            const listBtn = host.root.querySelector<HTMLElement>(
              `.conversation-item .title[data-id="${conversationId}"]`,
            );
            const updated = host.state.conversations.find((c) => c.id === conversationId);
            if (listBtn && updated) {
              listBtn.textContent = updated.title;
            }
          });
        },
        onUsage: (usage) => {
          if (typeof usage.prompt_tokens === "number" && usage.prompt_tokens > 0) {
            host.state.lastPromptTokens = usage.prompt_tokens;
            host.refreshContextUsagePanel();
          }
          void recordUsage({
            model: "deepseek-flash",
            promptTokens: usage.prompt_tokens ?? 0,
            completionTokens: usage.completion_tokens ?? 0,
            totalTokens: usage.total_tokens,
          });
        },
      });
      host.state.status = "完成";
      interrupted = false;
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        host.state.status = "已停止";
        interrupted = Boolean(content.trim());
      } else {
        host.state.error = host.describeStreamError(err instanceof Error ? err.message : String(err));
        host.state.status = "";
        interrupted = false;
      }
      if (mode === "fresh") {
        if (!content && host.state.error) {
          content = host.state.error;
        }
        if (!content) {
          content = "(空回复)";
        }
      }
    } finally {
      if (persistTimer !== null) {
        window.clearTimeout(persistTimer);
        persistTimer = null;
      }
      if (reasoning && !reasoningEndedAt) {
        reasoningEndedAt = Date.now();
      }
      if (assistantId) {
        await updateAssistant(conversationId, assistantId, {
          content,
          reasoningContent: reasoning || undefined,
          reasoningStartedAt,
          reasoningEndedAt,
          serverToolCalls,
          annotations,
          interrupted,
        });
        if (host.state.settings.autoCollapseThinking && reasoning) {
          host.thinkingOpen.set(assistantId, false);
        }
      }
      host.setAbort(null);
      host.state.streaming = false;
      await host.refreshList();
      if (skippedAttachments > 0) {
        host.state.error = `有 ${skippedAttachments} 个附件未能重新上传，本轮已跳过`;
      }
      host.render();
    }
  }

  let paintQueued = false;
  let persistTimer: number | null = null;
  let pendingPaint: PaintPayload | null = null;

  /** Updates a specific assistant bubble in the DOM without rebuilding the whole shell. */
  function paintAssistant(payload: PaintPayload): void {
    const messagesEl = host.root.querySelector('[data-role="messages"]');
    const inner = messagesEl?.querySelector(".messages-inner") ?? messagesEl;
    if (!messagesEl || !inner) {
      return;
    }
    let article = inner.querySelector<HTMLElement>(
      `.message.assistant[data-message-id="${payload.assistantId}"]`,
    );
    if (!article) {
      article = inner.querySelector<HTMLElement>(".message.assistant:last-of-type");
    }
    if (!article) {
      article = document.createElement("article");
      article.className = "message assistant";
      article.dataset.messageId = payload.assistantId;
      article.innerHTML = `<div class="body"></div>`;
      inner.appendChild(article);
    } else {
      article.dataset.messageId = payload.assistantId;
    }
    const messageId = article.dataset.messageId;
    const expanded = messageId && host.thinkingOpen.has(messageId) ? host.thinkingOpen.get(messageId)! : true;
    const thinkingHtml = renderThinkingBlock({
      reasoningContent: payload.reasoning,
      serverToolCalls: payload.serverToolCalls,
      liveCalls: payload.liveCalls,
      reasoningStartedAt: payload.reasoningStartedAt,
      reasoningEndedAt: payload.reasoningEndedAt,
      streaming: true,
      expanded,
    });
    const existingThinking = article.querySelector('[data-role="thinking"]');
    if (thinkingHtml) {
      if (existingThinking) {
        existingThinking.outerHTML = thinkingHtml;
      } else {
        const bodyEl = article.querySelector(".body");
        if (bodyEl) {
          bodyEl.insertAdjacentHTML("beforebegin", thinkingHtml);
        } else {
          article.insertAdjacentHTML("afterbegin", thinkingHtml);
        }
      }
      const details = article.querySelector<HTMLDetailsElement>('[data-role="thinking"]');
      details?.addEventListener("toggle", () => {
        const id = article?.dataset.messageId;
        if (id && details) {
          host.thinkingOpen.set(id, details.open);
        }
      });
    } else {
      existingThinking?.remove();
    }
    const body = article.querySelector(".body");
    if (body) {
      body.innerHTML = renderAnnotatedContent(
        payload.content || "…",
        payload.annotations,
        payload.serverToolCalls,
      );
      void mountMermaid(body);
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  /** Coalesces stream UI updates and throttles IndexedDB writes of the assistant draft. */
  function persistAndPaint(
    conversationId: string,
    assistantId: string,
    draft: Omit<PaintPayload, "conversationId" | "assistantId">,
  ): void {
    pendingPaint = { conversationId, assistantId, ...draft };
    const conv = host.state.conversations.find((c) => c.id === conversationId);
    if (conv) {
      const target = conv.messages.find((m) => m.id === assistantId);
      if (target?.role === "assistant") {
        target.content = draft.content;
        target.reasoningContent = draft.reasoning;
        target.reasoningStartedAt = draft.reasoningStartedAt;
        target.reasoningEndedAt = draft.reasoningEndedAt;
        target.serverToolCalls = draft.serverToolCalls;
        target.annotations = draft.annotations;
      }
    }
    if (!paintQueued) {
      paintQueued = true;
      requestAnimationFrame(() => {
        paintQueued = false;
        const pending = pendingPaint;
        if (!pending) {
          return;
        }
        paintAssistant(pending);
      });
    }
    if (persistTimer !== null) {
      return;
    }
    persistTimer = window.setTimeout(() => {
      persistTimer = null;
      const pending = pendingPaint;
      if (!pending) {
        return;
      }
      void updateAssistant(pending.conversationId, pending.assistantId, {
        content: pending.content,
        reasoningContent: pending.reasoning || undefined,
        reasoningStartedAt: pending.reasoningStartedAt,
        reasoningEndedAt: pending.reasoningEndedAt,
        serverToolCalls: pending.serverToolCalls,
        annotations: pending.annotations,
      });
    }, 400);
  }


  return {
    sendMessage,
    regenerateAssistant,
    continueAssistant,
    editUserAndResend,
  };
}
