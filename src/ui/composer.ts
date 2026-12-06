import type { ChatMessage } from "../store/conversations";
import {
  normalizeTemperature,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
  TEMPERATURE_STEP,
  type AppSettings,
} from "../store/settings";
import type { AppState } from "./appTypes";
import {
  estimateContextUsage,
  renderContextUsagePanel,
  type ContextUsageSnapshot,
} from "./contextUsage";
import {
  ATTACHMENT_ACCEPT,
  renderAttachmentStrip,
  type PendingAttachment,
} from "./attachments";
import { escapeHtml } from "./escape";
import {
  attachIconSvg,
  paramsIconSvg,
  searchChipIconSvg,
  thinkChipIconSvg,
} from "./icons";

/** Formats temperature for display (one decimal). */
export function formatTemperature(value: number): string {
  return normalizeTemperature(value).toFixed(1);
}

/** Builds the context-usage snapshot for the given path + optional draft. */
export function buildContextSnapshot(input: {
  messages: ChatMessage[];
  draft?: string;
  toolsEnabled: boolean;
}): ContextUsageSnapshot {
  return estimateContextUsage({
    messages: input.messages,
    draft: input.draft ?? "",
    toolsEnabled: input.toolsEnabled,
  });
}

/** Renders only the context usage panel HTML. */
export function renderContextPanelHtml(input: {
  messages: ChatMessage[];
  draft?: string;
  toolsEnabled: boolean;
  lastPromptTokens: number | null;
  expanded: boolean;
}): string {
  return renderContextUsagePanel(
    buildContextSnapshot({
      messages: input.messages,
      draft: input.draft,
      toolsEnabled: input.toolsEnabled,
    }),
    {
      lastPromptTokens: input.lastPromptTokens,
      expanded: input.expanded,
    },
  );
}

/** Renders the sampling panel. Thinking mode locks temperature to the official default. */
export function renderParamsPanel(settings: AppSettings): string {
  const thinkingOn = settings.thinkingEnabled;
  /** Thinking mode ignores temperature; keep official-default locked on. */
  const useDefault = thinkingOn || settings.temperatureUseDefault;
  const temp = formatTemperature(settings.temperature);
  const controlsDisabled = useDefault ? "disabled" : "";
  const checkDisabled = thinkingOn ? "disabled" : "";
  const hint = thinkingOn
    ? "思考模式下 temperature 不生效（官方文档）；请关闭深度思考后再自定义。"
    : "勾选时不传 temperature，由接口使用官方默认值；取消勾选后可自定义（0–2）。";
  return `
      <div class="composer-params" data-role="composer-params">
        <div class="composer-params-head">
          <span class="composer-params-title">参数</span>
          <button
            type="button"
            class="composer-params-close"
            data-action="close-params"
            title="关闭"
            aria-label="关闭参数"
          >×</button>
        </div>
        <label class="composer-params-check ${thinkingOn ? "is-locked" : ""}" title="${
          thinkingOn ? "思考模式不支持自定义 temperature" : ""
        }">
          <input
            type="checkbox"
            data-action="toggle-temperature-default"
            ${useDefault ? "checked" : ""}
            ${checkDisabled}
          />
          <span>使用官方默认 Temperature</span>
        </label>
        <div class="composer-params-row ${useDefault ? "is-disabled" : ""}">
          <div class="composer-params-label">Temperature</div>
          <div class="composer-params-controls">
            <input
              type="range"
              class="composer-params-slider"
              data-role="temperature-slider"
              min="${TEMPERATURE_MIN}"
              max="${TEMPERATURE_MAX}"
              step="${TEMPERATURE_STEP}"
              value="${temp}"
              ${controlsDisabled}
              aria-label="Temperature"
            />
            <input
              type="number"
              class="composer-params-number"
              data-role="temperature-input"
              min="${TEMPERATURE_MIN}"
              max="${TEMPERATURE_MAX}"
              step="${TEMPERATURE_STEP}"
              value="${temp}"
              ${controlsDisabled}
              aria-label="Temperature 数值"
            />
          </div>
        </div>
        <p class="composer-params-hint">${hint}</p>
      </div>`;
}

/** Builds the centered composer card used on empty and chat screens. */
export function renderComposer(state: Pick<
  AppState,
  | "settings"
  | "streaming"
  | "paramsPanelOpen"
  | "lastPromptTokens"
  | "contextUsageExpanded"
  | "error"
  | "status"
  | "pendingAttachments"
> & { pathMessages: ChatMessage[] }): string {
  const aboveComposer = state.paramsPanelOpen
    ? renderParamsPanel(state.settings)
    : renderContextPanelHtml({
        messages: state.pathMessages,
        draft: "",
        toolsEnabled: state.settings.webSearchEnabled,
        lastPromptTokens: state.lastPromptTokens,
        expanded: state.contextUsageExpanded,
      });
  const attachStrip = renderAttachmentStrip(state.pendingAttachments, {
    removable: true,
    disabled: state.streaming,
  });
  return `
      <div class="composer-stack">
        ${aboveComposer}
        <form class="composer-card" data-role="composer">
          ${attachStrip}
          <textarea name="prompt" placeholder="请输入消息" ${state.streaming ? "disabled" : ""}></textarea>
          <div class="composer-toolbar">
            <div class="composer-tools">
              <button
                type="button"
                class="chip ${state.settings.thinkingEnabled ? "active" : ""}"
                data-action="toggle-thinking"
                ${state.streaming ? "disabled" : ""}
                aria-pressed="${state.settings.thinkingEnabled}"
                title="深度思考"
              >${thinkChipIconSvg()}<span class="chip-label-full">深度思考</span><span class="chip-label-short">思考</span></button>
              <button
                type="button"
                class="chip ${state.settings.webSearchEnabled ? "active" : ""}"
                data-action="toggle-web-search"
                ${state.streaming ? "disabled" : ""}
                aria-pressed="${state.settings.webSearchEnabled}"
                title="${
                  state.settings.thinkingEnabled
                    ? "联网搜索（深度思考搜索）"
                    : "联网搜索"
                }"
              >${searchChipIconSvg()}<span class="chip-label-full">联网搜索</span><span class="chip-label-short">联网</span></button>
              <button
                type="button"
                class="chip"
                data-action="pick-attachment"
                ${state.streaming ? "disabled" : ""}
                title="上传附件"
                aria-label="上传附件"
              >${attachIconSvg()}<span class="chip-label-full">附件</span><span class="chip-label-short">附件</span></button>
              <input
                type="file"
                data-role="attach-input"
                accept="${ATTACHMENT_ACCEPT}"
                multiple
                hidden
              />
            </div>
            <div class="composer-actions">
              ${
                state.streaming
                  ? `<button type="button" class="stop-btn" data-action="stop">停止</button>`
                  : ""
              }
              <button
                type="button"
                class="params-btn ${state.paramsPanelOpen ? "active" : ""}"
                data-action="toggle-params"
                title="参数"
                aria-label="采样参数"
                aria-pressed="${state.paramsPanelOpen}"
              >${paramsIconSvg()}</button>
              <button type="submit" class="send-btn" title="发送" ${state.streaming ? "disabled" : ""}>↑</button>
            </div>
          </div>
        </form>
        <div class="status-line ${state.error ? "error" : ""}">${escapeHtml(state.error || state.status)}</div>
      </div>
    `;
}

/** Re-export for callers that stage draft files. */
export type { PendingAttachment };
