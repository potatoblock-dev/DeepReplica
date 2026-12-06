import {
  fetchUserBalance,
  pickBalance,
  verifyApiKey,
} from "../api/balance";
import {
  streamChat,
  type ContentAnnotation,
  type ServerToolCall,
  type ServerToolStep,
  type StreamChatMessage,
} from "../api/streamChat";
import {
  appendChildMessage,
  appendMessage,
  applyApiTitle,
  createConversation,
  deleteAllConversations,
  deleteConversation,
  findMessage,
  getActivePath,
  getConversation,
  listConversations,
  renameConversation,
  setActiveLeaf,
  updateAssistant,
  type ChatMessage,
  type Conversation,
} from "../store/conversations";
import {
  applyFontScale,
  applyTheme,
  loadSettings,
  normalizeTemperature,
  saveSettings,
} from "../store/settings";
import {
  aggregateUsage,
  recordUsage,
  type UsageRange,
} from "../store/usageLedger";
import type { AppState, SettingsTab } from "./appTypes";
import { ensureCitationPopover } from "./citationPopover";
import { renderChatShell } from "./chatShell";
import {
  formatTemperature,
  renderContextPanelHtml,
} from "./composer";
import { decodeCodeAttr } from "./markdown";
import { mountMermaid, resetMermaidTheme } from "./mermaidMount";
import { SETTINGS_TAB_IDS } from "./settingsNav";
import { renderSettingsPageHtml } from "./settingsPage";
import {
  flattenToolCalls,
  renderAnnotatedContent,
  renderThinkingBlock,
  upsertLiveCall,
} from "./thinking";
import { ensureUsageChartTooltip } from "./usageChart";
import { clearApiKey, hasApiKey, loadApiKey, saveApiKey } from "../vault/keyVault";


/** Mounts the DeepReplica chat shell into the given root element. */
export async function mountApp(root: HTMLElement): Promise<void> {
  const initialSettings = await loadSettings();
  const state: AppState = {
    conversations: [],
    activeId: null,
    settings: initialSettings,
    keyPresent: await hasApiKey(),
    settingsOpen: false,
    settingsTab: "api",
    settingsDrillIn: false,
    promptsPane: "skill",
    usageRange: initialSettings.usageRange,
    usageAggregate: null,
    balanceInfo: null,
    balanceError: "",
    usageBusy: false,
    sidebarCollapsed: false,
    sidebarOpen: false,
    streaming: false,
    status: "",
    error: "",
    renamingId: null,
    editingMessageId: null,
    lastPromptTokens: null,
    contextUsageExpanded: false,
    paramsPanelOpen: false,
    settingsSaving: false,
    deleteAllStep: 0,
    deleteAllBusy: false,
  };

  applyFontScale(state.settings.fontScale);
  applyTheme(state.settings.theme);

  let abortController: AbortController | null = null;
  /** Remembers per-message thinking open state across paints (auto-collapse + user toggles). */
  const thinkingOpen = new Map<string, boolean>();

  /** Reloads balance + local usage aggregate for the data-management panel. */
  async function refreshUsagePanel(): Promise<void> {
    state.usageBusy = true;
    state.balanceError = "";
    if (state.settingsOpen && state.settingsTab === "usage") {
      render();
    }
    try {
      state.usageAggregate = await aggregateUsage(state.usageRange);
      if (state.keyPresent) {
        const apiKey = await loadApiKey();
        if (apiKey) {
          const balance = await fetchUserBalance(state.settings.apiBase, apiKey);
          state.balanceInfo = pickBalance(balance);
        } else {
          state.balanceInfo = null;
          state.balanceError = "无法读取 API key";
        }
      } else {
        state.balanceInfo = null;
      }
    } catch (err) {
      state.balanceError = err instanceof Error ? err.message : String(err);
    } finally {
      state.usageBusy = false;
      if (state.settingsOpen && state.settingsTab === "usage") {
        render();
      }
    }
  }

  /** Applies a time range, persists it, and reloads the usage chart. */
  async function applyUsageRange(range: UsageRange): Promise<void> {
    state.usageRange = range;
    state.settings = { ...state.settings, usageRange: range };
    await saveSettings(state.settings);
    await refreshUsagePanel();
  }

  /** Loads the data-management tab: refresh aggregate + chart as soon as entered. */
  async function enterUsageSettingsTab(): Promise<void> {
    state.settingsTab = "usage";
    state.settingsDrillIn = true;
    state.error = "";
    state.status = "";
    await refreshUsagePanel();
  }

  /** Reloads conversation list from IndexedDB and keeps a valid active id. */
  async function refreshList(): Promise<void> {
    state.conversations = await listConversations();
    if (!state.activeId && state.conversations.length > 0) {
      state.activeId = state.conversations[0].id;
    }
    if (state.activeId && !state.conversations.some((c) => c.id === state.activeId)) {
      state.activeId = state.conversations[0]?.id ?? null;
    }
  }

  /** Returns the currently selected conversation from the in-memory list. */
  function activeConversation(): Conversation | null {
    return state.conversations.find((c) => c.id === state.activeId) ?? null;
  }

  /** Updates the context panel in-place without rebuilding the whole shell. */
  function refreshContextUsagePanel(draft?: string): void {
    if (state.paramsPanelOpen) {
      return;
    }
    const el = root.querySelector<HTMLElement>('[data-role="context-usage"]');
    if (!el) {
      return;
    }
    const text =
      draft ??
      root.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.value ??
      "";
    const active = activeConversation();
    const path = active ? getActivePath(active) : [];
    const html = renderContextPanelHtml({
      messages: path,
      draft: text,
      toolsEnabled: state.settings.webSearchEnabled,
      lastPromptTokens: state.lastPromptTokens,
      expanded: state.contextUsageExpanded,
    });
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    const next = wrap.firstElementChild;
    if (next) {
      el.replaceWith(next);
    }
  }

  /** One-time click handler so the ring toggle survives local panel refreshes. */
  function ensureContextToggleDelegation(): void {
    if (root.dataset.ctxToggleDelegate === "1") {
      return;
    }
    root.dataset.ctxToggleDelegate = "1";
    root.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-action="toggle-context-usage"]',
      );
      if (!target || !root.contains(target)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      state.paramsPanelOpen = false;
      state.contextUsageExpanded = !state.contextUsageExpanded;
      render();
    });
  }

  /** Full-window settings page: left categories, right content (mobile: drill-in levels). */
  function renderSettingsPage(): void {
    root.innerHTML = renderSettingsPageHtml(state);
    bindEvents();
  }

  /** Renders the full shell from current state. */
  function render(): void {
    if (state.settingsOpen) {
      renderSettingsPage();
      return;
    }

    const active = activeConversation();
    root.innerHTML = renderChatShell(state, active, thinkingOpen);

    const messagesEl = root.querySelector('[data-role="messages"]');
    if (messagesEl) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    bindEvents();
    void mountMermaid(root);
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
      state.error = "复制失败";
      render();
    }
  }

  /** One-time root click delegation so copy buttons survive stream paints. */
  function ensureCopyDelegation(): void {
    if (root.dataset.copyDelegate === "1") {
      return;
    }
    root.dataset.copyDelegate = "1";
    root.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-action="copy-code"], [data-action="copy-message"]',
      );
      if (!target || !root.contains(target)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void handleCopyClick(target);
    });
  }

  /**
   * One-time change delegation for the usage time-range select.
   * Avoids handleAction.preventDefault (which can break native selects)
   * and survives full settings re-renders.
   */
  function ensureUsageRangeDelegation(): void {
    if (root.dataset.usageRangeDelegate === "1") {
      return;
    }
    root.dataset.usageRangeDelegate = "1";
    root.addEventListener("change", (event) => {
      const select = (event.target as HTMLElement | null)?.closest?.("select[data-role='usage-range']");
      if (!(select instanceof HTMLSelectElement) || !root.contains(select)) {
        return;
      }
      const value = select.value;
      if (value === "today" || value === "7d" || value === "30d") {
        void applyUsageRange(value);
      }
    });
  }

  /** Wires click and form handlers after each render. */
  function bindEvents(): void {
    ensureCopyDelegation();
    ensureCitationPopover(root);
    ensureUsageChartTooltip(root);
    ensureUsageRangeDelegation();
    ensureContextToggleDelegation();
    if (state.deleteAllStep > 0) {
      const onKey = (event: KeyboardEvent): void => {
        if (event.key !== "Escape" || state.deleteAllBusy) {
          return;
        }
        state.deleteAllStep = 0;
        render();
      };
      window.addEventListener("keydown", onKey, { once: true });
    }
    root.querySelectorAll("[data-action]").forEach((el) => {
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

    root.querySelectorAll<HTMLButtonElement>(".conversation-item .title").forEach((btn) => {
      btn.addEventListener("dblclick", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const renameId = btn.dataset.renameId;
        if (renameId && !state.streaming) {
          state.renamingId = renameId;
          render();
        }
      });
    });

    const renameInput = root.querySelector<HTMLInputElement>('[data-role="rename-input"]');
    if (renameInput) {
      renameInput.focus();
      renameInput.select();
      renameInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void commitRename(renameInput.dataset.id, renameInput.value);
        } else if (event.key === "Escape") {
          event.preventDefault();
          state.renamingId = null;
          render();
        }
      });
      renameInput.addEventListener("blur", () => {
        void commitRename(renameInput.dataset.id, renameInput.value);
      });
    }

    const editInput = root.querySelector<HTMLTextAreaElement>('[data-role="edit-user-input"]');
    if (editInput) {
      editInput.focus();
      editInput.setSelectionRange(editInput.value.length, editInput.value.length);
    }

    const form = root.querySelector<HTMLFormElement>('[data-role="composer"]');
    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      void sendMessage(form);
    });

    const textarea = form?.querySelector<HTMLTextAreaElement>("textarea");
    textarea?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        void sendMessage(form!);
      }
    });
    textarea?.addEventListener("input", () => {
      refreshContextUsagePanel(textarea.value);
    });

    const tempSlider = root.querySelector<HTMLInputElement>('[data-role="temperature-slider"]');
    const tempInput = root.querySelector<HTMLInputElement>('[data-role="temperature-input"]');
    /** Keeps slider and number field in sync without a full shell re-render. */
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
      if (state.settings.temperatureUseDefault) {
        return;
      }
      const next = normalizeTemperature(raw);
      state.settings = { ...state.settings, temperature: next };
      syncTemperatureControls(next);
      if (persist) {
        await saveSettings(state.settings);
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

    root.querySelectorAll<HTMLDetailsElement>('[data-role="thinking"]').forEach((details) => {
      details.addEventListener("toggle", () => {
        const messageId = details.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
        if (messageId) {
          thinkingOpen.set(messageId, details.open);
        }
      });
    });
  }

  /** Persists a sidebar rename, or cancels when the title is unchanged empty after trim rules. */
  async function commitRename(conversationId: string | undefined, title: string): Promise<void> {
    if (!conversationId || state.renamingId !== conversationId) {
      return;
    }
    state.renamingId = null;
    try {
      await renameConversation(conversationId, title);
      await refreshList();
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err);
    }
    render();
  }

  /** Handles sidebar and settings button actions. */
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

    if (action === "open-history") {
      state.sidebarOpen = true;
      state.sidebarCollapsed = false;
      render();
      return;
    }
    if (action === "close-history") {
      state.sidebarOpen = false;
      render();
      return;
    }
    if (action === "toggle-thinking") {
      state.settings.thinkingEnabled = !state.settings.thinkingEnabled;
      await saveSettings(state.settings);
      render();
      return;
    }
    if (action === "toggle-web-search") {
      state.settings.webSearchEnabled = !state.settings.webSearchEnabled;
      await saveSettings(state.settings);
      render();
      return;
    }
    if (action === "toggle-params") {
      if (state.paramsPanelOpen) {
        state.paramsPanelOpen = false;
      } else {
        state.contextUsageExpanded = false;
        state.paramsPanelOpen = true;
      }
      render();
      return;
    }
    if (action === "close-params") {
      state.paramsPanelOpen = false;
      render();
      return;
    }
    if (action === "toggle-temperature-default") {
      // Thinking mode ignores temperature, so the default checkbox stays locked.
      if (state.settings.thinkingEnabled) {
        return;
      }
      state.settings = {
        ...state.settings,
        temperatureUseDefault: !state.settings.temperatureUseDefault,
      };
      await saveSettings(state.settings);
      render();
      return;
    }
    if (action === "new") {
      const created = await createConversation();
      state.activeId = created.id;
      state.sidebarOpen = false;
      state.error = "";
      state.status = "";
      state.editingMessageId = null;
      await refreshList();
      render();
      return;
    }
    if (action === "select" && id) {
      state.activeId = id;
      state.sidebarOpen = false;
      state.error = "";
      state.status = "";
      state.editingMessageId = null;
      render();
      return;
    }
    if (action === "delete" && id) {
      await deleteConversation(id);
      if (state.activeId === id) {
        state.activeId = null;
      }
      if (state.renamingId === id) {
        state.renamingId = null;
      }
      await refreshList();
      if (!state.activeId) {
        const created = await createConversation();
        state.activeId = created.id;
        await refreshList();
      }
      render();
      return;
    }
    if (action === "delete-all-open") {
      state.deleteAllStep = 1;
      state.deleteAllBusy = false;
      render();
      return;
    }
    if (action === "delete-all-dismiss") {
      if (state.deleteAllBusy || event.target !== el) {
        return;
      }
      state.deleteAllStep = 0;
      render();
      return;
    }
    if (action === "delete-all-cancel") {
      if (state.deleteAllBusy) {
        return;
      }
      state.deleteAllStep = 0;
      render();
      return;
    }
    if (action === "delete-all-continue") {
      if (state.deleteAllBusy) {
        return;
      }
      state.deleteAllStep = 2;
      render();
      return;
    }
    if (action === "delete-all-confirm") {
      if (state.deleteAllBusy) {
        return;
      }
      state.deleteAllBusy = true;
      render();
      if (abortController) {
        abortController.abort();
        abortController = null;
        state.streaming = false;
      }
      try {
        await deleteAllConversations();
        state.activeId = null;
        state.renamingId = null;
        state.editingMessageId = null;
        thinkingOpen.clear();
        const created = await createConversation();
        state.activeId = created.id;
        state.status = "已删除全部对话";
        state.error = "";
        state.deleteAllStep = 0;
        await refreshList();
      } catch (err) {
        state.error = err instanceof Error ? err.message : "删除全部对话失败";
        state.status = "";
      } finally {
        state.deleteAllBusy = false;
        render();
      }
      return;
    }
    if ((action === "branch-prev" || action === "branch-next") && id) {
      if (state.streaming || !state.activeId) {
        return;
      }
      const target = el?.dataset.target;
      if (!target) {
        return;
      }
      await setActiveLeaf(state.activeId, target);
      await refreshList();
      render();
      return;
    }
    if (action === "edit-user" && id) {
      if (state.streaming) {
        return;
      }
      state.editingMessageId = id;
      render();
      return;
    }
    if (action === "cancel-edit-user") {
      state.editingMessageId = null;
      render();
      return;
    }
    if (action === "save-edit-user" && id) {
      const input = root.querySelector<HTMLTextAreaElement>(
        `[data-role="edit-user-input"][data-id="${id}"]`,
      );
      const nextContent = input?.value.trim() ?? "";
      if (!nextContent) {
        return;
      }
      await editUserAndResend(id, nextContent);
      return;
    }
    if (action === "regenerate" && id) {
      await regenerateAssistant(id);
      return;
    }
    if (action === "continue" && id) {
      await continueAssistant(id);
      return;
    }
    if (action === "open-settings") {
      state.settingsOpen = true;
      state.settingsTab = "api";
      state.settingsDrillIn = false;
      state.sidebarOpen = false;
      state.error = "";
      state.status = "";
      render();
      return;
    }
    if (action === "close-settings") {
      state.settingsOpen = false;
      state.settingsDrillIn = false;
      state.error = "";
      state.status = "";
      render();
      return;
    }
    if (action === "settings-menu") {
      state.settingsDrillIn = false;
      state.error = "";
      state.status = "";
      render();
      return;
    }
    if (action === "settings-tab" && id && SETTINGS_TAB_IDS.has(id as SettingsTab)) {
      if (id === "usage") {
        await enterUsageSettingsTab();
        return;
      }
      state.settingsTab = id as SettingsTab;
      state.settingsDrillIn = true;
      state.error = "";
      state.status = "";
      render();
      return;
    }
    if (action === "prompts-pane" && id) {
      if (id === "skill" || id === "rule") {
        state.promptsPane = id;
        render();
      }
      return;
    }
    if (action === "refresh-usage") {
      await refreshUsagePanel();
      return;
    }
    if (action === "font-scale" && id) {
      if (id === "sm" || id === "md" || id === "lg") {
        state.settings = { ...state.settings, fontScale: id };
        await saveSettings(state.settings);
        render();
      }
      return;
    }
    if (action === "theme-mode" && id) {
      if (id === "light" || id === "dark" || id === "system") {
        state.settings = { ...state.settings, theme: id };
        await saveSettings(state.settings);
        resetMermaidTheme();
        render();
      }
      return;
    }
    if (action === "toggle-auto-collapse") {
      state.settings = {
        ...state.settings,
        autoCollapseThinking: !state.settings.autoCollapseThinking,
      };
      await saveSettings(state.settings);
      render();
      return;
    }
    if (action === "clear-key") {
      await clearApiKey();
      state.keyPresent = false;
      state.status = "已清除 API key";
      state.error = "";
      const formError = root.querySelector<HTMLElement>('[data-role="settings-form-error"]');
      if (formError) {
        formError.textContent = "";
        formError.hidden = true;
      }
      render();
      return;
    }
    if (action === "save-settings") {
      if (state.settingsSaving) {
        return;
      }
      const panel = root.querySelector<HTMLElement>('[data-role="settings-panel"]');
      const keyInput = panel?.querySelector<HTMLInputElement>('input[name="apiKey"]');
      const baseInput = panel?.querySelector<HTMLInputElement>('input[name="apiBase"]');
      const saveBtn = panel?.querySelector<HTMLButtonElement>('[data-action="save-settings"]');
      const formError = panel?.querySelector<HTMLElement>('[data-role="settings-form-error"]');
      const rawKey = keyInput?.value.trim() ?? "";
      const nextBase = (baseInput?.value.trim() || state.settings.apiBase).replace(/\/$/, "");

      /** Shows/clears the inline API-form error without rebuilding the panel. */
      const showFormError = (message: string): void => {
        if (!formError) {
          return;
        }
        formError.textContent = message;
        formError.hidden = !message;
      };

      showFormError("");
      if (!/^https?:\/\/\S+$/i.test(nextBase)) {
        showFormError("API 根地址需以 http:// 或 https:// 开头");
        return;
      }
      if (rawKey && rawKey.length < 8) {
        showFormError("API Key 长度异常，请检查是否粘贴完整");
        return;
      }

      // Verify a newly entered key first; never persist an unusable credential.
      if (rawKey) {
        state.settingsSaving = true;
        state.status = "正在校验 API Key…";
        state.error = "";
        if (saveBtn) {
          saveBtn.disabled = true;
          saveBtn.textContent = "校验中…";
        }
        const check = await verifyApiKey(nextBase, rawKey);
        if (!check.ok) {
          state.settingsSaving = false;
          state.status = "";
          state.error = check.message;
          if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = "保存";
          }
          showFormError(check.message);
          const statusLine = root.querySelector<HTMLElement>(".status-line");
          if (statusLine) {
            statusLine.textContent = check.message;
            statusLine.classList.add("error");
          }
          return;
        }
      }

      state.settings = { ...state.settings, apiBase: nextBase };
      await saveSettings(state.settings);
      if (rawKey) {
        await saveApiKey(rawKey);
        state.keyPresent = true;
      }
      state.settingsSaving = false;
      state.status = rawKey ? "设置已保存，API Key 校验通过" : "设置已保存";
      state.error = "";
      if (keyInput) {
        keyInput.value = "";
      }
      render();
      return;
    }
    if (action === "stop") {
      abortController?.abort();
      abortController = null;
      state.streaming = false;
      state.status = "已停止";
      render();
    }
  }

  /** Rewrites raw stream failures into actionable guidance for the user. */
  function describeStreamError(message: string): string {
    if (/\b401\b/.test(message) || /authentication\s*fails/i.test(message)) {
      return "API Key 无效或已失效（401）。请在「设置 → API」重新填写，保存前会自动校验。";
    }
    return message;
  }

  /** Ensures an API key is present before starting a stream. */
  function requireApiKeyOrPrompt(): boolean {
    if (state.keyPresent) {
      return true;
    }
    state.settingsOpen = true;
    state.settingsTab = "api";
    state.settingsDrillIn = true;
    state.error = "请先在设置中填写 API key";
    render();
    return false;
  }

  /** Maps an active-path ChatMessage to a StreamChatMessage row. */
  function toStreamMessage(m: ChatMessage, prefix = false): StreamChatMessage {
    if (m.role === "user") {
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
      (m) => m.role === "user" || m.role === "assistant",
    );
    if (mode === "prefix") {
      return path
        .filter(
          (m, index) =>
            m.role === "user" ||
            m.content.trim().length > 0 ||
            m.serverToolCalls?.length ||
            index === path.length - 1,
        )
        .map((m, index, arr) => toStreamMessage(m, index === arr.length - 1 && m.role === "assistant"));
    }
    const withoutTrailingEmpty = path.slice(0, -1);
    return withoutTrailingEmpty
      .filter((m) => m.role === "user" || m.content.trim().length > 0 || m.serverToolCalls?.length)
      .map((m) => toStreamMessage(m));
  }

  /** Sends the composer text as a new user turn under the current leaf. */
  async function sendMessage(form: HTMLFormElement): Promise<void> {
    if (state.streaming) {
      return;
    }
    const textarea = form.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    const prompt = textarea?.value.trim() ?? "";
    if (!prompt) {
      return;
    }
    if (!requireApiKeyOrPrompt()) {
      return;
    }
    if (!state.activeId) {
      const created = await createConversation();
      state.activeId = created.id;
    }
    const conversationId = state.activeId;
    state.editingMessageId = null;
    if (textarea) {
      textarea.value = "";
    }
    await appendMessage(conversationId, { role: "user", content: prompt });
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
    if (state.streaming || !state.activeId) {
      return;
    }
    if (!requireApiKeyOrPrompt()) {
      return;
    }
    const conversation = await getConversation(state.activeId);
    if (!conversation) {
      return;
    }
    const target = findMessage(conversation, assistantId);
    if (!target || target.role !== "assistant") {
      return;
    }
    const conversationId = state.activeId;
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
    if (state.streaming || !state.activeId) {
      return;
    }
    if (!requireApiKeyOrPrompt()) {
      return;
    }
    const conversation = await getConversation(state.activeId);
    if (!conversation) {
      return;
    }
    const target = findMessage(conversation, assistantId);
    if (!target || target.role !== "assistant" || !target.content.trim()) {
      return;
    }
    if (target.serverToolCalls?.some((s) => s.calls?.length)) {
      state.error = "使用过联网工具的回复无法续写，请改用重新生成";
      render();
      return;
    }
    await setActiveLeaf(state.activeId, assistantId);
    await runAssistantStream({
      conversationId: state.activeId,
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
    if (state.streaming || !state.activeId) {
      return;
    }
    if (!requireApiKeyOrPrompt()) {
      return;
    }
    const conversation = await getConversation(state.activeId);
    if (!conversation) {
      return;
    }
    const target = findMessage(conversation, messageId);
    if (!target || target.role !== "user") {
      return;
    }
    const conversationId = state.activeId;
    state.editingMessageId = null;
    await appendChildMessage(conversationId, target.parentId, {
      role: "user",
      content,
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

  /** Shared streaming loop for send / regenerate / continue / edit-resend. */
  async function runAssistantStream(opts: StreamRunOptions): Promise<void> {
    const { conversationId, assistantId, mode } = opts;
    state.error = "";
    state.status = opts.statusLabel;
    state.streaming = true;
    if (assistantId) {
      thinkingOpen.set(assistantId, true);
    }
    await refreshList();
    render();

    const apiKey = await loadApiKey();
    if (!apiKey) {
      state.streaming = false;
      state.keyPresent = false;
      state.error = "无法读取 API key，请重新保存";
      render();
      return;
    }

    const conversation = await getConversation(conversationId);
    if (!conversation) {
      state.streaming = false;
      state.error = "对话不存在";
      render();
      return;
    }

    const history = buildHistory(conversation, mode);
    const userTurns = getActivePath(conversation).filter((m) => m.role === "user").length;
    const enableTitle = conversation.titleSource === "default" && userTurns <= 1;

    abortController = new AbortController();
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
        apiBase: state.settings.apiBase,
        apiKey,
        thinkingEnabled: state.settings.thinkingEnabled,
        webToolsEnabled: mode === "prefix" ? false : state.settings.webSearchEnabled,
        enableTitle,
        prefixCompletion: mode === "prefix",
        // Official docs: temperature is not sent while thinking is enabled.
        temperature:
          state.settings.thinkingEnabled || state.settings.temperatureUseDefault
            ? undefined
            : normalizeTemperature(state.settings.temperature),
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
            await refreshList();
            const listBtn = root.querySelector<HTMLElement>(
              `.conversation-item .title[data-id="${conversationId}"]`,
            );
            const updated = state.conversations.find((c) => c.id === conversationId);
            if (listBtn && updated) {
              listBtn.textContent = updated.title;
            }
          });
        },
        onUsage: (usage) => {
          if (typeof usage.prompt_tokens === "number" && usage.prompt_tokens > 0) {
            state.lastPromptTokens = usage.prompt_tokens;
            refreshContextUsagePanel();
          }
          void recordUsage({
            model: "deepseek-flash",
            promptTokens: usage.prompt_tokens ?? 0,
            completionTokens: usage.completion_tokens ?? 0,
            totalTokens: usage.total_tokens,
          });
        },
      });
      state.status = "完成";
      interrupted = false;
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        state.status = "已停止";
        interrupted = Boolean(content.trim());
      } else {
        state.error = describeStreamError(err instanceof Error ? err.message : String(err));
        state.status = "";
        interrupted = false;
      }
      if (mode === "fresh") {
        if (!content && state.error) {
          content = state.error;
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
        if (state.settings.autoCollapseThinking && reasoning) {
          thinkingOpen.set(assistantId, false);
        }
      }
      abortController = null;
      state.streaming = false;
      await refreshList();
      render();
    }
  }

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

  let paintQueued = false;
  let persistTimer: number | null = null;
  let pendingPaint: PaintPayload | null = null;

  /** Updates a specific assistant bubble in the DOM without rebuilding the whole shell. */
  function paintAssistant(payload: PaintPayload): void {
    const messagesEl = root.querySelector('[data-role="messages"]');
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
    const expanded = messageId && thinkingOpen.has(messageId) ? thinkingOpen.get(messageId)! : true;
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
          thinkingOpen.set(id, details.open);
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
    const conv = state.conversations.find((c) => c.id === conversationId);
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

  await refreshList();
  if (!state.activeId) {
    const created = await createConversation();
    state.activeId = created.id;
    await refreshList();
  }
  if (!state.keyPresent) {
    state.settingsOpen = true;
    state.settingsTab = "api";
    state.settingsDrillIn = true;
  }
  render();
}
