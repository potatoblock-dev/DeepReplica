import type { BalanceInfo } from "../api/balance";
import type { ImportSummary } from "../history/importArchive";
import type { AppSettings } from "../store/settings";
import type { Conversation } from "../store/conversations";
import type { UsageAggregate, UsageRange } from "../store/usageLedger";
import type { PendingAttachment } from "./attachments";

/** Stream entry points returned by createStreamBridge (avoids reverse-importing app.ts). */
export type StreamBridge = {
  sendMessage(form: HTMLFormElement): Promise<void>;
  regenerateAssistant(messageId: string): Promise<void>;
  continueAssistant(messageId: string): Promise<void>;
  editUserAndResend(messageId: string, content: string): Promise<void>;
};

/** Host surface for streaming helpers; abort stays owned by mountApp. */
export type StreamHost = {
  root: HTMLElement;
  state: AppState;
  thinkingOpen: Map<string, boolean>;
  render(): void;
  refreshList(): Promise<void>;
  refreshContextUsagePanel(draft?: string): void;
  describeStreamError(message: string): string;
  requireApiKeyOrPrompt(): boolean;
  setAbort(controller: AbortController | null): void;
  abortStream(): void;
};

/** Host surface for bindEvents / handleAction domains. */
export type ActionHost = StreamHost & {
  refreshUsagePanel(): Promise<void>;
  applyUsageRange(range: UsageRange): Promise<void>;
  enterUsageSettingsTab(): Promise<void>;
  stream: StreamBridge;
};

export type SettingsTab =
  | "api"
  | "prompts"
  | "usage"
  | "chats"
  | "language"
  | "font"
  | "personalization"
  | "theme"
  | "about";

export type PromptsPane = "skill" | "rule";

export type SettingsNavIcon =
  | "key"
  | "data"
  | "chats"
  | "prompts"
  | "user"
  | "theme"
  | "globe"
  | "type"
  | "external"
  | "info";

export type SettingsNavTab = {
  kind: "tab";
  id: SettingsTab;
  label: string;
  icon: SettingsNavIcon;
};

export type SettingsNavLink = {
  kind: "link";
  label: string;
  href: string;
  icon: SettingsNavIcon;
};

export type SettingsNavItem = SettingsNavTab | SettingsNavLink;

/** Mutable UI state owned by mountApp and shared via host objects. */
export type AppState = {
  conversations: Conversation[];
  activeId: string | null;
  settings: AppSettings;
  keyPresent: boolean;
  /** Saved key with only the first and last four characters visible. */
  apiKeyPreview: string;
  /** Whether the usage time-range menu is open. */
  usageRangeOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  /**
   * Mobile/portrait drill-in: false = category list only, true = category content.
   * Desktop split view ignores this and always shows both panes.
   */
  settingsDrillIn: boolean;
  /** Mobile-only Skill/Rule pane within the prompts settings page. */
  promptsPane: PromptsPane;
  usageRange: UsageRange;
  usageAggregate: UsageAggregate | null;
  balanceInfo: BalanceInfo | null;
  balanceError: string;
  usageBusy: boolean;
  sidebarCollapsed: boolean;
  /** Mobile-style conversation drawer over the main chat. */
  sidebarOpen: boolean;
  streaming: boolean;
  status: string;
  error: string;
  /** Conversation id currently being renamed in the sidebar. */
  renamingId: string | null;
  /** User message id currently open in the inline editor. */
  editingMessageId: string | null;
  /** Last completed request's API prompt_tokens for calibration display. */
  lastPromptTokens: number | null;
  /** Whether the context-usage detail panel is expanded under the ring. */
  contextUsageExpanded: boolean;
  /** Composer sampling params panel (mutually exclusive with context detail). */
  paramsPanelOpen: boolean;
  /** True while the API settings form is verifying/saving a candidate key. */
  settingsSaving: boolean;
  /** Delete-all confirm: 0 closed, 1 first warn, 2 final confirm. */
  deleteAllStep: 0 | 1 | 2;
  /** True while wipe + recreate runs after final confirm. */
  deleteAllBusy: boolean;
  /** History import confirm dialog: 0 closed, 1 awaiting overwrite confirmation. */
  importStep: 0 | 1;
  /** True while an archive import is writing to IndexedDB. */
  importBusy: boolean;
  /** Summary of the parsed archive shown in the confirm dialog. */
  importSummary: ImportSummary | null;
  /** File name of the archive awaiting confirmation. */
  importFileName: string;
  /** True while the history archive is being packaged for download. */
  transferBusy: boolean;
  /** Composer draft attachments (File stays in memory until upload). */
  pendingAttachments: PendingAttachment[];
};
