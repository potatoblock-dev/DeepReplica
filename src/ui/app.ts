import {
  fetchUserBalance,
  pickBalance,
} from "../api/balance";
import {
  createConversation,
  getActivePath,
  listConversations,
  type Conversation,
} from "../store/conversations";
import {
  applyFontScale,
  applyTheme,
  loadSettings,
  saveSettings,
} from "../store/settings";
import {
  aggregateUsage,
  type UsageRange,
} from "../store/usageLedger";
import { bindAppEvents } from "./actions";
import type { ActionHost, AppState, StreamHost } from "./appTypes";
import { renderChatShell } from "./chatShell";
import { renderContextPanelHtml } from "./composer";
import { mountMermaid } from "./mermaidMount";
import { renderSettingsPageHtml } from "./settingsPage";
import { createStreamBridge } from "./streamSession";
import { maskApiKey } from "./apiKeyField";
import { hasApiKey, loadApiKey } from "../vault/keyVault";

/** Mounts the DeepReplica chat shell into the given root element. */
export async function mountApp(root: HTMLElement): Promise<void> {
  const initialSettings = await loadSettings();
  const keyPresent = await hasApiKey();
  const storedKey = keyPresent ? await loadApiKey() : null;
  const state: AppState = {
    conversations: [],
    activeId: null,
    settings: initialSettings,
    keyPresent,
    apiKeyPreview: storedKey ? maskApiKey(storedKey) : "",
    usageRangeOpen: false,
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
    importStep: 0,
    importBusy: false,
    importSummary: null,
    importFileName: "",
    transferBusy: false,
    pendingAttachments: [],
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

  /** Stores the active abort controller (single owner in mountApp). */
  function setAbort(controller: AbortController | null): void {
    abortController = controller;
  }

  /** Aborts an in-flight stream if one is active. */
  function abortStream(): void {
    abortController?.abort();
    abortController = null;
  }

  const streamHost: StreamHost = {
    root,
    state,
    thinkingOpen,
    render,
    refreshList,
    refreshContextUsagePanel,
    describeStreamError,
    requireApiKeyOrPrompt,
    setAbort,
    abortStream,
  };

  const stream = createStreamBridge(streamHost);

  const actionHost: ActionHost = {
    ...streamHost,
    refreshUsagePanel,
    applyUsageRange,
    enterUsageSettingsTab,
    stream,
  };

  /** Delegates post-render wiring to the actions module. */
  function bindEvents(): void {
    bindAppEvents(actionHost);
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
