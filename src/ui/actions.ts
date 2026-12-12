import {
  createConversation,
  deleteAllConversations,
  deleteConversation,
  findMessage,
  listConversations,
  renameConversation,
  setActiveLeaf,
  type Conversation,
} from "../store/conversations";
import {
  normalizeTemperature,
  saveSettings,
} from "../store/settings";
import type { ActionHost, SettingsTab } from "./appTypes";
import {
  createPendingAttachment,
  MAX_PENDING_ATTACHMENTS,
  revokePendingPreviews,
} from "./attachments";
import { buildHistoryArchive, downloadArchive } from "../history/exportArchive";
import {
  commitImport,
  prepareImport,
  type PreparedImport,
} from "../history/importArchive";
import { clearFiles } from "../store/files";
import { bindApiKeyMask, clearApiKeyDraft } from "./apiKeyField";

/**
 * Parsed archive awaiting overwrite confirmation.
 * Module scope so it survives the re-render that recreates the action bindings.
 */
let preparedImport: PreparedImport | null = null;
import { ensureCitationPopover } from "./citationPopover";
import { formatTemperature } from "./composer";
import { decodeCodeAttr } from "./markdown";
import { resetMermaidTheme } from "./mermaidMount";
import { SETTINGS_TAB_IDS } from "./settingsNav";
import { saveSettingsAction } from "./settingsActions";
import { ensureUsageChartTooltip } from "./usageChart";
import { clearApiKey } from "../vault/keyVault";

/** Wires click/form handlers and action domains for a mounted app host. */
export function bindAppEvents(host: ActionHost): void {
  /** Returns the currently selected conversation from the in-memory list. */
  function activeConversation(): Conversation | null {
    return host.state.conversations.find((c) => c.id === host.state.activeId) ?? null;
  }

  /** One-time click handler so the ring toggle survives local panel refreshes. */
  function ensureContextToggleDelegation(): void {
    if (host.root.dataset.ctxToggleDelegate === "1") {
      return;
    }
    host.root.dataset.ctxToggleDelegate = "1";
    host.root.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-action="toggle-context-usage"]',
      );
      if (!target || !host.root.contains(target)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      host.state.paramsPanelOpen = false;
      host.state.contextUsageExpanded = !host.state.contextUsageExpanded;
      host.render();
    });
  }

  /** Copies code or message text to the clipboard and briefly flashes the button label. */
  async function handleCopyClick(btn: HTMLElement): Promise<void> {
    const action = btn.dataset.action;
    let text = "";
    try {
      if (action === "copy-code") {
        text = decodeCodeAttr(btn.dataset.code ?? "");
      } else if (action === "copy-message" && btn.dataset.id) {
        const conv = activeConversation();
        const msg = conv ? findMessage(conv, btn.dataset.id) : undefined;
        text = msg?.content ?? "";
      }
      if (!text) {
        return;
      }
      await navigator.clipboard.writeText(text);
      const label = btn.querySelector<HTMLElement>(".msg-action-label");
      const previous = label?.textContent ?? btn.textContent ?? "复制";
      if (label) {
        label.textContent = "已复制";
      } else {
        btn.textContent = "已复制";
      }
      btn.classList.add("copied");
      window.setTimeout(() => {
        if (!btn.isConnected) {
          return;
        }
        if (label?.isConnected) {
          label.textContent = previous;
        } else if (!btn.querySelector(".msg-action-icon")) {
          btn.textContent = previous;
        }
        btn.classList.remove("copied");
      }, 1200);
    } catch {
      host.state.error = "复制失败";
      host.render();
    }
  }

  /** One-time host.root click delegation so copy buttons survive stream paints. */
  function ensureCopyDelegation(): void {
    if (host.root.dataset.copyDelegate === "1") {
      return;
    }
    host.root.dataset.copyDelegate = "1";
    host.root.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-action="copy-code"], [data-action="copy-message"]',
      );
      if (!target || !host.root.contains(target)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void handleCopyClick(target);
    });
  }

  /** Closes the usage-range menu when a click lands outside it or Escape is pressed. */
  function ensureUsageRangeDelegation(): void {
    if (host.root.dataset.usageRangeDelegate === "1") {
      return;
    }
    host.root.dataset.usageRangeDelegate = "1";
    host.root.addEventListener("click", (event) => {
      if (!host.state.usageRangeOpen) {
        return;
      }
      // The trigger's own click re-renders before this bubbles, so test the original node.
      if (event.target instanceof Element && event.target.closest("[data-role='usage-range']")) {
        return;
      }
      host.state.usageRangeOpen = false;
      if (host.root.querySelector("[data-role='usage-range']")) {
        host.render();
      }
    });
    host.root.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !host.state.usageRangeOpen) {
        return;
      }
      host.state.usageRangeOpen = false;
      host.render();
    });
  }

  /** Lets the auto-collapse switch respond to Enter and Space as well as click. */
  function bindSwitchKeys(): void {
    host.root.querySelectorAll<HTMLElement>('[role="switch"][data-action]').forEach((el) => {
      el.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") {
          return;
        }
        event.preventDefault();
        void handleAction(el.dataset.action, el.dataset.id, event, el);
      });
    });
  }

  /** True when a drag payload carries OS files rather than selected text. */
  function dragHasFiles(event: DragEvent): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes("Files");
  }

  /** True when the draft composer is visible and can accept dropped or pasted files. */
  function canStageFiles(): boolean {
    return (
      !host.state.streaming &&
      !host.state.settingsOpen &&
      Boolean(host.root.querySelector('[data-role="composer"] textarea'))
    );
  }

  /** Extracts File objects from a paste payload (screenshots, copied files). */
  function clipboardFiles(data: DataTransfer | null): File[] {
    if (!data) {
      return [];
    }
    const direct = Array.from(data.files);
    if (direct.length > 0) {
      return direct;
    }
    const out: File[] = [];
    for (const item of Array.from(data.items)) {
      if (item.kind !== "file") {
        continue;
      }
      const file = item.getAsFile();
      if (file) {
        out.push(file);
      }
    }
    return out;
  }

  /**
   * One-time drag wiring: dropping OS files anywhere over the chat stages them.
   * A window-level guard stops the browser from navigating to the dropped file
   * when the pointer is outside the shell.
   */
  function ensureFileDropTarget(): void {
    if (host.root.dataset.fileDrop === "1") {
      return;
    }
    host.root.dataset.fileDrop = "1";
    /** Counts nested dragenter/dragleave pairs so the hint does not flicker. */
    let depth = 0;
    /** Clears the drop hint and the watchdog in one place. */
    let watchdog = 0;
    /** Hides the drop hint and forgets nesting state. */
    const clearDrop = (): void => {
      depth = 0;
      window.clearTimeout(watchdog);
      watchdog = 0;
      host.root.classList.remove("is-file-dragging");
    };
    /**
     * Shows the hint and re-arms a watchdog. Some browsers never fire `dragleave`
     * when the pointer leaves the window or the drag is cancelled, so a silent
     * drag must expire on its own instead of leaving the overlay stuck.
     */
    const markDrag = (): void => {
      host.root.classList.add("is-file-dragging");
      window.clearTimeout(watchdog);
      watchdog = window.setTimeout(clearDrop, 1000);
    };

    host.root.addEventListener("dragenter", (event) => {
      if (!dragHasFiles(event) || !canStageFiles()) {
        return;
      }
      event.preventDefault();
      depth += 1;
      markDrag();
    });
    host.root.addEventListener("dragover", (event) => {
      if (!dragHasFiles(event) || !canStageFiles()) {
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
      markDrag();
    });
    host.root.addEventListener("dragleave", () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        clearDrop();
      }
    });
    host.root.addEventListener("drop", (event) => {
      // Read `files` instead of `types`: an empty type list must still block the
      // browser's default "open the dropped file" navigation.
      const files = event.dataTransfer?.files;
      if (!files?.length) {
        return;
      }
      event.preventDefault();
      clearDrop();
      if (!canStageFiles()) {
        return;
      }
      void addPendingFiles(files);
    });
    window.addEventListener("dragover", (event) => {
      if (dragHasFiles(event)) {
        event.preventDefault();
      }
    });
    window.addEventListener("drop", (event) => {
      if (!event.dataTransfer?.files?.length) {
        return;
      }
      event.preventDefault();
      clearDrop();
    });
    // Escape / cancelled drags fire dragend with no matching drop.
    window.addEventListener("dragend", clearDrop);
  }

  /** Wires click and form handlers after each host.render. */
  function bindEvents(): void {
    ensureCopyDelegation();
    ensureCitationPopover(host.root);
    ensureUsageChartTooltip(host.root);
    ensureUsageRangeDelegation();
    bindSwitchKeys();
    const apiKeyInput = host.root.querySelector<HTMLInputElement>('input[name="apiKey"]');
    if (apiKeyInput) {
      bindApiKeyMask(apiKeyInput);
    }
    ensureContextToggleDelegation();
    ensureFileDropTarget();
    if (host.state.deleteAllStep > 0 || host.state.importStep > 0) {
      const onKey = (event: KeyboardEvent): void => {
        if (
          event.key !== "Escape" ||
          host.state.deleteAllBusy ||
          host.state.importBusy
        ) {
          return;
        }
        host.state.deleteAllStep = 0;
        resetImport();
        host.render();
      };
      window.addEventListener("keydown", onKey, { once: true });
    }
    host.root.querySelectorAll("[data-action]").forEach((el) => {
      el.addEventListener("click", (event) => {
        const target = event.currentTarget as HTMLElement;
        const action = target.dataset.action;
        if (
          action === "copy-code" ||
          action === "copy-message" ||
          action === "toggle-context-usage"
        ) {
          return;
        }
        const id = target.dataset.id;
        void handleAction(action, id, event, target);
      });
    });

    host.root.querySelectorAll<HTMLButtonElement>(".conversation-item .title").forEach((btn) => {
      btn.addEventListener("dblclick", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const renameId = btn.dataset.renameId;
        if (renameId && !host.state.streaming) {
          host.state.renamingId = renameId;
          host.render();
        }
      });
    });

    const renameInput = host.root.querySelector<HTMLInputElement>('[data-role="rename-input"]');
    if (renameInput) {
      renameInput.focus();
      renameInput.select();
      renameInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void commitRename(renameInput.dataset.id, renameInput.value);
        } else if (event.key === "Escape") {
          event.preventDefault();
          host.state.renamingId = null;
          host.render();
        }
      });
      renameInput.addEventListener("blur", () => {
        void commitRename(renameInput.dataset.id, renameInput.value);
      });
    }

    const editInput = host.root.querySelector<HTMLTextAreaElement>('[data-role="edit-user-input"]');
    if (editInput) {
      editInput.focus();
      editInput.setSelectionRange(editInput.value.length, editInput.value.length);
    }

    const form = host.root.querySelector<HTMLFormElement>('[data-role="composer"]');
    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      void host.stream.sendMessage(form);
    });

    form?.addEventListener("paste", (event) => {
      const files = clipboardFiles(event.clipboardData);
      if (files.length === 0) {
        return;
      }
      event.preventDefault();
      void addPendingFiles(files);
    });

    const textarea = form?.querySelector<HTMLTextAreaElement>("textarea");
    textarea?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        void host.stream.sendMessage(form!);
      }
    });
    textarea?.addEventListener("input", () => {
      host.refreshContextUsagePanel(textarea.value);
    });

    const attachInput = host.root.querySelector<HTMLInputElement>('[data-role="attach-input"]');
    attachInput?.addEventListener("change", () => {
      void addPendingFiles(attachInput.files);
      attachInput.value = "";
    });

    const importInput = host.root.querySelector<HTMLInputElement>('[data-role="import-input"]');
    importInput?.addEventListener("change", () => {
      const file = importInput.files?.[0];
      importInput.value = "";
      void stageImportFile(file);
    });

    const tempSlider = host.root.querySelector<HTMLInputElement>('[data-role="temperature-slider"]');
    const tempInput = host.root.querySelector<HTMLInputElement>('[data-role="temperature-input"]');
    /** Keeps slider and number field in sync without a full shell re-host.render. */
    const syncTemperatureControls = (value: number): void => {
      const text = formatTemperature(value);
      if (tempSlider) {
        tempSlider.value = text;
      }
      if (tempInput) {
        tempInput.value = text;
      }
    };
    /** Applies a custom temperature; optionally persists to IndexedDB. */
    const applyTemperatureValue = async (raw: unknown, persist: boolean): Promise<void> => {
      if (host.state.settings.temperatureUseDefault) {
        return;
      }
      const next = normalizeTemperature(raw);
      host.state.settings = { ...host.state.settings, temperature: next };
      syncTemperatureControls(next);
      if (persist) {
        await saveSettings(host.state.settings);
      }
    };
    tempSlider?.addEventListener("input", () => {
      void applyTemperatureValue(tempSlider.value, false);
    });
    tempSlider?.addEventListener("change", () => {
      void applyTemperatureValue(tempSlider.value, true);
    });
    tempInput?.addEventListener("change", () => {
      void applyTemperatureValue(tempInput.value, true);
    });
    tempInput?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void applyTemperatureValue(tempInput.value, true);
      }
    });

    host.root.querySelectorAll<HTMLDetailsElement>('[data-role="thinking"]').forEach((details) => {
      details.addEventListener("toggle", () => {
        const messageId = details.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
        if (messageId) {
          host.thinkingOpen.set(messageId, details.open);
        }
      });
    });
  }

  /** Drops draft attachments and revokes any object URLs. */
  function clearPendingAttachments(): void {
    revokePendingPreviews(host.state.pendingAttachments);
    host.state.pendingAttachments = [];
  }

  /** Stages selected, pasted or dropped files with soft limits and Chinese errors. */
  async function addPendingFiles(fileList: FileList | File[] | null): Promise<void> {
    if (!fileList?.length || host.state.streaming) {
      return;
    }
    const next = [...host.state.pendingAttachments];
    const errors: string[] = [];
    for (const file of Array.from(fileList)) {
      if (next.length >= MAX_PENDING_ATTACHMENTS) {
        errors.push(`最多同时添加 ${MAX_PENDING_ATTACHMENTS} 个附件`);
        break;
      }
      const created = await createPendingAttachment(file);
      if (!created.ok) {
        errors.push(created.error);
        continue;
      }
      next.push(created.value);
    }
    host.state.pendingAttachments = next;
    host.state.error = errors[0] ?? "";
    if (!errors[0]) {
      host.state.status = "";
    }
    host.render();
  }

  /** Packages every stored conversation into a v3 archive and downloads it. */
  async function exportHistory(): Promise<void> {
    if (host.state.transferBusy) {
      return;
    }
    host.state.transferBusy = true;
    host.state.error = "";
    host.state.status = "";
    host.render();
    try {
      const conversations = await listConversations();
      if (conversations.every((conversation) => conversation.messages.length === 0)) {
        host.state.error = "没有可导出的对话";
        return;
      }
      downloadArchive(buildHistoryArchive(conversations));
      host.state.status = `已导出 ${conversations.length} 个对话`;
    } catch (err) {
      host.state.error = err instanceof Error ? err.message : "导出失败";
    } finally {
      host.state.transferBusy = false;
      host.render();
    }
  }

  /** Parses a chosen archive and opens the overwrite confirmation dialog. */
  async function stageImportFile(file: File | undefined): Promise<void> {
    if (!file || host.state.importBusy) {
      return;
    }
    host.state.importBusy = true;
    host.state.error = "";
    host.state.status = "";
    host.render();
    try {
      preparedImport = await prepareImport(file);
      host.state.importSummary = preparedImport.summary;
      host.state.importFileName = preparedImport.fileName;
      host.state.importStep = 1;
    } catch (err) {
      preparedImport = null;
      host.state.importSummary = null;
      host.state.importFileName = "";
      host.state.importStep = 0;
      host.state.error = err instanceof Error ? err.message : "导入失败";
    } finally {
      host.state.importBusy = false;
      host.render();
    }
  }

  /** Clears the import dialog and drops the parsed archive. */
  function resetImport(): void {
    preparedImport = null;
    host.state.importStep = 0;
    host.state.importSummary = null;
    host.state.importFileName = "";
  }

  /** Replaces all local history with the parsed archive. */
  async function confirmImport(): Promise<void> {
    const prepared = preparedImport;
    if (!prepared || host.state.importBusy) {
      return;
    }
    host.state.importBusy = true;
    host.state.error = "";
    host.render();
    host.abortStream();
    host.state.streaming = false;
    try {
      await commitImport(prepared);
      const imported = prepared.summary.sessions;
      resetImport();
      host.state.activeId = null;
      host.state.renamingId = null;
      host.state.editingMessageId = null;
      host.thinkingOpen.clear();
      clearPendingAttachments();
      await host.refreshList();
      host.state.status = `已导入 ${imported} 个对话`;
    } catch (err) {
      host.state.error = err instanceof Error ? err.message : "导入失败";
      host.state.status = "";
    } finally {
      host.state.importBusy = false;
      host.render();
    }
  }

  /** Persists a sidebar rename, or cancels when the title is unchanged empty after trim rules. */
  async function commitRename(conversationId: string | undefined, title: string): Promise<void> {
    if (!conversationId || host.state.renamingId !== conversationId) {
      return;
    }
    host.state.renamingId = null;
    try {
      await renameConversation(conversationId, title);
      await host.refreshList();
    } catch (err) {
      host.state.error = err instanceof Error ? err.message : String(err);
    }
    host.render();
  }

  /** Handles sidebar and history button actions. */
  async function handleSidebarAction(
    action: string,
    id: string | undefined,
    event: Event,
    el?: HTMLElement,
  ): Promise<void> {
    if (action === "open-history") {
        host.state.sidebarOpen = true;
        host.state.sidebarCollapsed = false;
        host.render();
        return;
      }
    if (action === "close-history") {
        host.state.sidebarOpen = false;
        host.render();
        return;
      }
    if (action === "new") {
        const created = await createConversation();
        host.state.activeId = created.id;
        host.state.sidebarOpen = false;
        host.state.error = "";
        host.state.status = "";
        host.state.editingMessageId = null;
        clearPendingAttachments();
        await host.refreshList();
        host.render();
        return;
      }
    if (action === "select" && id) {
        host.state.activeId = id;
        host.state.sidebarOpen = false;
        host.state.error = "";
        host.state.status = "";
        host.state.editingMessageId = null;
        clearPendingAttachments();
        host.render();
        return;
      }
    if (action === "delete" && id) {
        await deleteConversation(id);
        if (host.state.activeId === id) {
          host.state.activeId = null;
        }
        if (host.state.renamingId === id) {
          host.state.renamingId = null;
        }
        await host.refreshList();
        if (!host.state.activeId) {
          const created = await createConversation();
          host.state.activeId = created.id;
          await host.refreshList();
        }
        host.render();
        return;
      }
    if (action === "delete-all-open") {
        host.state.deleteAllStep = 1;
        host.state.deleteAllBusy = false;
        host.render();
        return;
      }
    if (action === "delete-all-dismiss") {
        if (host.state.deleteAllBusy || event.target !== el) {
          return;
        }
        host.state.deleteAllStep = 0;
        host.render();
        return;
      }
    if (action === "delete-all-cancel") {
        if (host.state.deleteAllBusy) {
          return;
        }
        host.state.deleteAllStep = 0;
        host.render();
        return;
      }
    if (action === "delete-all-continue") {
        if (host.state.deleteAllBusy) {
          return;
        }
        host.state.deleteAllStep = 2;
        host.render();
        return;
      }
    if (action === "delete-all-confirm") {
        if (host.state.deleteAllBusy) {
          return;
        }
        host.state.deleteAllBusy = true;
        host.render();
        host.abortStream();
        host.state.streaming = false;
        try {
          await deleteAllConversations();
          await clearFiles();
          host.state.activeId = null;
          host.state.renamingId = null;
          host.state.editingMessageId = null;
          host.thinkingOpen.clear();
          const created = await createConversation();
          host.state.activeId = created.id;
          host.state.status = "已删除全部对话";
          host.state.error = "";
          host.state.deleteAllStep = 0;
          await host.refreshList();
        } catch (err) {
          host.state.error = err instanceof Error ? err.message : "删除全部对话失败";
          host.state.status = "";
        } finally {
          host.state.deleteAllBusy = false;
          host.render();
        }
        return;
      }
      if ((action === "branch-prev" || action === "branch-next") && id) {
        if (host.state.streaming || !host.state.activeId) {
          return;
        }
        const target = el?.dataset.target;
        if (!target) {
          return;
        }
        await setActiveLeaf(host.state.activeId, target);
        await host.refreshList();
        host.render();
        return;
      }
  }

  /** Handles composer chip / params / stop actions. */
  async function handleComposerAction(
    action: string,
    id: string | undefined,
    event: Event,
    el?: HTMLElement,
  ): Promise<void> {
    if (action === "toggle-thinking") {
        host.state.settings.thinkingEnabled = !host.state.settings.thinkingEnabled;
        await saveSettings(host.state.settings);
        host.render();
        return;
      }
    if (action === "toggle-web-search") {
        host.state.settings.webSearchEnabled = !host.state.settings.webSearchEnabled;
        await saveSettings(host.state.settings);
        host.render();
        return;
      }
    if (action === "toggle-params") {
        if (host.state.paramsPanelOpen) {
          host.state.paramsPanelOpen = false;
        } else {
          host.state.contextUsageExpanded = false;
          host.state.paramsPanelOpen = true;
        }
        host.render();
        return;
      }
    if (action === "close-params") {
        host.state.paramsPanelOpen = false;
        host.render();
        return;
      }
    if (action === "toggle-temperature-default") {
        // Thinking mode ignores temperature, so the default checkbox stays locked.
        if (host.state.settings.thinkingEnabled) {
          return;
        }
        host.state.settings = {
          ...host.state.settings,
          temperatureUseDefault: !host.state.settings.temperatureUseDefault,
        };
        await saveSettings(host.state.settings);
        host.render();
        return;
      }
    if (action === "stop") {
        host.abortStream();
        host.state.streaming = false;
        host.state.status = "已停止";
        host.render();
        return;
      }
    if (action === "pick-attachment") {
      if (host.state.streaming) {
        return;
      }
      host.root.querySelector<HTMLInputElement>('[data-role="attach-input"]')?.click();
      return;
    }
    if (action === "remove-attachment" && id) {
      const removed = host.state.pendingAttachments.find((a) => a.id === id);
      if (removed?.previewUrl) {
        URL.revokeObjectURL(removed.previewUrl);
      }
      host.state.pendingAttachments = host.state.pendingAttachments.filter((a) => a.id !== id);
      host.render();
      return;
    }
  }

  /** Handles message edit / regenerate / continue actions. */
  async function handleMessageAction(
    action: string,
    id: string | undefined,
    event: Event,
    el?: HTMLElement,
  ): Promise<void> {
    if (action === "edit-user" && id) {
        if (host.state.streaming) {
          return;
        }
        host.state.editingMessageId = id;
        host.render();
        return;
      }
    if (action === "cancel-edit-user") {
        host.state.editingMessageId = null;
        host.render();
        return;
      }
    if (action === "save-edit-user" && id) {
        const input = host.root.querySelector<HTMLTextAreaElement>(
          `[data-role="edit-user-input"][data-id="${id}"]`,
        );
        const nextContent = input?.value.trim() ?? "";
        if (!nextContent) {
          return;
        }
        await host.stream.editUserAndResend(id, nextContent);
        return;
      }
    if (action === "regenerate" && id) {
        await host.stream.regenerateAssistant(id);
        return;
      }
    if (action === "continue" && id) {
        await host.stream.continueAssistant(id);
        return;
      }
  }

  /** Handles settings navigation and form actions. */
  async function handleSettingsAction(
    action: string,
    id: string | undefined,
    event: Event,
    el?: HTMLElement,
  ): Promise<void> {
    if (action === "open-settings") {
        host.state.settingsOpen = true;
        host.state.settingsTab = "api";
        host.state.settingsDrillIn = false;
        host.state.sidebarOpen = false;
        host.state.error = "";
        host.state.status = "";
        host.render();
        return;
      }
    if (action === "close-settings") {
        host.state.settingsOpen = false;
        host.state.settingsDrillIn = false;
        host.state.error = "";
        host.state.status = "";
        host.render();
        return;
      }
    if (action === "settings-menu") {
        host.state.settingsDrillIn = false;
        host.state.error = "";
        host.state.status = "";
        host.render();
        return;
      }
    if (action === "settings-tab" && id && SETTINGS_TAB_IDS.has(id as SettingsTab)) {
        if (id === "usage") {
          await host.enterUsageSettingsTab();
          return;
        }
        host.state.settingsTab = id as SettingsTab;
        host.state.settingsDrillIn = true;
        host.state.error = "";
        host.state.status = "";
        host.render();
        return;
      }
    if (action === "prompts-pane" && id) {
        if (id === "skill" || id === "rule") {
          host.state.promptsPane = id;
          host.render();
        }
        return;
      }
    if (action === "export-history") {
        await exportHistory();
        return;
      }
    if (action === "import-history") {
        if (host.state.importBusy) {
          return;
        }
        host.root.querySelector<HTMLInputElement>('[data-role="import-input"]')?.click();
        return;
      }
    if (action === "import-cancel") {
        if (host.state.importBusy) {
          return;
        }
        // Ignore clicks that bubble from inside the dialog body.
        if (el?.classList.contains("ds-modal-overlay") && event.target !== el) {
          return;
        }
        resetImport();
        host.render();
        return;
      }
    if (action === "import-confirm") {
        await confirmImport();
        return;
      }
    if (action === "usage-range-toggle") {
        host.state.usageRangeOpen = !host.state.usageRangeOpen;
        host.render();
        return;
      }
    if (action === "usage-range" && id) {
        if (id === "today" || id === "7d" || id === "30d") {
          host.state.usageRangeOpen = false;
          await host.applyUsageRange(id);
        }
        return;
      }
    if (action === "refresh-usage") {
        await host.refreshUsagePanel();
        return;
      }
    if (action === "font-scale" && id) {
        if (id === "sm" || id === "md" || id === "lg") {
          host.state.settings = { ...host.state.settings, fontScale: id };
          await saveSettings(host.state.settings);
          host.render();
        }
        return;
      }
    if (action === "theme-mode" && id) {
        if (id === "light" || id === "dark" || id === "system") {
          host.state.settings = { ...host.state.settings, theme: id };
          await saveSettings(host.state.settings);
          resetMermaidTheme();
          host.render();
        }
        return;
      }
    if (action === "toggle-auto-collapse") {
        host.state.settings = {
          ...host.state.settings,
          autoCollapseThinking: !host.state.settings.autoCollapseThinking,
        };
        await saveSettings(host.state.settings);
        host.render();
        return;
      }
    if (action === "clear-key") {
        await clearApiKey();
        clearApiKeyDraft();
        host.state.keyPresent = false;
        host.state.apiKeyPreview = "";
        host.state.status = "已清除 API key";
        host.state.error = "";
        const formError = host.root.querySelector<HTMLElement>('[data-role="settings-form-error"]');
        if (formError) {
          formError.textContent = "";
          formError.hidden = true;
        }
        host.render();
        return;
      }
    if (action === "save-settings") {
      await saveSettingsAction(host);
      return;
    }
  }

  /** Dispatches a data-action click to the matching domain handler. */
  async function handleAction(
    action: string | undefined,
    id: string | undefined,
    event: Event,
    el?: HTMLElement,
  ): Promise<void> {
    if (!action) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    await handleSidebarAction(action, id, event, el);
    await handleComposerAction(action, id, event, el);
    await handleMessageAction(action, id, event, el);
    await handleSettingsAction(action, id, event, el);
  }


  bindEvents();
}
