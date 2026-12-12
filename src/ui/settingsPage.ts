import type { AppState } from "./appTypes";
import { escapeHtml } from "./escape";
import { SETTINGS_TABS, renderSettingsNavList } from "./settingsNav";
import { renderSettingsSection } from "./settingsSections";

/** True when settings use stacked drill-in (mobile / portrait) instead of split panes. */
export function isSettingsStackLayout(): boolean {
  return window.matchMedia("(max-width: 800px), (orientation: portrait)").matches;
}

/** DeepSeek-style centered confirm dialog for wipe-all (two-step). */
export function renderDeleteAllModal(state: Pick<AppState, "deleteAllStep" | "deleteAllBusy">): string {
  if (state.deleteAllStep === 0) {
    return "";
  }
  const step = state.deleteAllStep;
  const busy = state.deleteAllBusy;
  const title = step === 1 ? "删除全部对话？" : "再次确认删除";
  const body =
    step === 1
      ? "将清除本机全部对话记录。API 密钥、设置与用量账本会保留。此操作不可恢复。"
      : "请再次确认：删除后无法找回对话内容。确定继续？";
  const primaryAction = step === 1 ? "delete-all-continue" : "delete-all-confirm";
  const primaryLabel = step === 1 ? "继续删除" : busy ? "删除中…" : "删除全部对话";
  return `
      <div class="ds-modal-overlay" data-action="delete-all-dismiss" aria-hidden="false">
        <div
          class="ds-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-all-title"
          data-role="delete-all-modal"
        >
          <div class="ds-modal-header">
            <h2 id="delete-all-title" class="ds-modal-title">${title}</h2>
            <button
              type="button"
              class="ds-modal-close"
              data-action="delete-all-cancel"
              title="关闭"
              aria-label="关闭"
              ${busy ? "disabled" : ""}
            >×</button>
          </div>
          <div class="ds-modal-body">${body}</div>
          <div class="ds-modal-footer" aria-busy="${busy}">
            <button
              type="button"
              class="ds-btn ds-btn-outlined"
              data-action="delete-all-cancel"
              ${busy ? "disabled" : ""}
            >取消</button>
            <button
              type="button"
              class="ds-btn ${step === 1 ? "ds-btn-danger-outlined" : "ds-btn-danger"}"
              data-action="${primaryAction}"
              ${busy ? "disabled" : ""}
            >${primaryLabel}</button>
          </div>
        </div>
      </div>`;
}

/** DeepSeek-style centered confirm dialog for archive import (overwrites history). */
export function renderImportModal(
  state: Pick<AppState, "importStep" | "importBusy" | "importSummary" | "importFileName">,
): string {
  if (state.importStep === 0) {
    return "";
  }
  const busy = state.importBusy;
  const summary = state.importSummary;
  const summaryText = summary
    ? `${summary.sessions} 个对话 · ${summary.messages} 条消息 · ${summary.images} 张图片`
    : "—";
  return `
      <div class="ds-modal-overlay" data-action="import-cancel" aria-hidden="false">
        <div
          class="ds-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-history-title"
          data-role="import-modal"
        >
          <div class="ds-modal-header">
            <h2 id="import-history-title" class="ds-modal-title">导入对话？</h2>
            <button
              type="button"
              class="ds-modal-close"
              data-action="import-cancel"
              title="关闭"
              aria-label="关闭"
              ${busy ? "disabled" : ""}
            >×</button>
          </div>
          <div class="ds-modal-body">
            <p class="ds-modal-file">${escapeHtml(state.importFileName || "归档文件")}</p>
            <p class="ds-modal-summary">${escapeHtml(summaryText)}</p>
            <p>导入会清空本机全部对话并替换为归档内容，密钥与设置不受影响。此操作不可恢复。</p>
          </div>
          <div class="ds-modal-footer" aria-busy="${busy}">
            <button
              type="button"
              class="ds-btn ds-btn-outlined"
              data-action="import-cancel"
              ${busy ? "disabled" : ""}
            >取消</button>
            <button
              type="button"
              class="ds-btn ds-btn-danger"
              data-action="import-confirm"
              ${busy ? "disabled" : ""}
            >${busy ? "导入中…" : "覆盖导入"}</button>
          </div>
        </div>
      </div>`;
}

/** Builds full-window settings page HTML (left categories, right content). */
export function renderSettingsPageHtml(state: AppState): string {
  const activeTab = SETTINGS_TABS.find((t) => t.id === state.settingsTab);
  const stacked = isSettingsStackLayout();
  const inDetail = stacked && state.settingsDrillIn;
  const pageClass = [
    "settings-page",
    inDetail ? "is-detail" : "is-menu",
  ].join(" ");
  return `
      <div class="${pageClass}">
        <aside class="settings-nav" aria-label="设置分类">
          <button
            type="button"
            class="settings-back"
            data-action="${inDetail ? "settings-menu" : "close-settings"}"
            title="${inDetail ? "返回设置分类" : "返回对话"}"
          >← 返回</button>
          <div class="settings-nav-title">${
            inDetail ? escapeHtml(activeTab?.label ?? "设置") : "设置"
          }</div>
          <nav class="settings-nav-list">
            ${renderSettingsNavList(state.settingsTab)}
          </nav>
        </aside>
        <main class="settings-main">
          ${renderSettingsSection(state)}
          <p class="status-line ${state.error ? "error" : ""}">${escapeHtml(state.error || state.status)}</p>
        </main>
      </div>
      ${renderDeleteAllModal(state)}
      ${renderImportModal(state)}
    `;
}
