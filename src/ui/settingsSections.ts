import type { FontScale, ThemeMode } from "../store/settings";
import type { AppState } from "./appTypes";
import { escapeHtml } from "./escape";
import {
  themeDarkIconSvg,
  themeLightIconSvg,
  themeSystemIconSvg,
} from "./icons";
import { PLATFORM_USAGE_URL } from "./settingsNav";
import { maskApiKey, readApiKeyDraft } from "./apiKeyField";
import {
  formatCny,
  formatTokens,
  renderUsageBarChart,
  renderUsageRangeSwitch,
} from "./usageChart";

/** Renders one settings category panel for the right-hand content area. */
export function renderSettingsSection(state: AppState): string {
  if (state.settingsTab === "api") {
    const keyHint = state.keyPresent
      ? "已保存。字段显示开头 4 位与末尾 4 位，便于核对；输入新值可覆盖。"
      : "尚未配置 API key；密钥不会进入 localStorage。";
    const draftMask = readApiKeyDraft();
    const keyValue = draftMask ? maskApiKey(draftMask) : state.apiKeyPreview;
    return `
      <div class="settings-stack" data-role="settings-panel">
        <header class="settings-page-head">
          <h2>API</h2>
          <p>对话只保存在本机，没有应用服务器。密钥经加密后写入 IndexedDB，保存前会先校验有效性。</p>
        </header>
        <div class="settings-cells">
          <p class="settings-form-error" data-role="settings-form-error" hidden></p>
          <div class="settings-cell">
            <div class="settings-cell-label">API Key</div>
            <div class="settings-pill-field">
              <input
                type="text"
                name="apiKey"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                placeholder="请输入 API Key"
                value="${escapeHtml(keyValue)}"
              />
            </div>
            <p class="settings-cell-hint">${keyHint}</p>
          </div>
          <div class="settings-cell">
            <div class="settings-cell-label">API 根地址</div>
            <div class="settings-pill-field">
              <input
                type="url"
                name="apiBase"
                spellcheck="false"
                value="${escapeHtml(state.settings.apiBase)}"
              />
            </div>
            <p class="settings-cell-hint">默认 <code>https://api.deepseek.com</code>，一般无需修改。</p>
          </div>
          <div class="settings-cell settings-cell-row">
            <div class="settings-cell-copy">
              <div class="settings-cell-label">保存更改</div>
              <p class="settings-cell-hint">清除密钥后需重新填写才能发消息。</p>
            </div>
            <div class="settings-cell-actions">
              <button type="button" class="settings-btn settings-btn-danger" data-action="clear-key">清除密钥</button>
              <button
                type="button"
                class="settings-btn settings-btn-primary"
                data-action="save-settings"
                ${state.settingsSaving ? "disabled" : ""}
              >${state.settingsSaving ? "校验中…" : "保存"}</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  if (state.settingsTab === "prompts") {
    return `
    <div class="settings-stack settings-prompts pane-${state.promptsPane}">
      <header class="settings-page-head">
        <h2>提示词</h2>
        <p>Skill 与 Rule 写在同一页，后续编辑器会接在这里。</p>
      </header>
      <div class="settings-pane-switch" role="tablist" aria-label="Skill 与 Rule">
        <button
          type="button"
          role="tab"
          class="settings-pane-btn ${state.promptsPane === "skill" ? "active" : ""}"
          aria-selected="${state.promptsPane === "skill"}"
          data-action="prompts-pane"
          data-id="skill"
        >Skill</button>
        <button
          type="button"
          role="tab"
          class="settings-pane-btn ${state.promptsPane === "rule" ? "active" : ""}"
          aria-selected="${state.promptsPane === "rule"}"
          data-action="prompts-pane"
          data-id="rule"
        >Rule</button>
      </div>
      <div class="settings-panel-flat">
        <section class="settings-block" data-pane="skill">
          <div class="settings-block-head">
            <h3>Skill</h3>
            <p>可复用的技能说明，按需注入对话。</p>
          </div>
          <div class="settings-placeholder">Skill 编辑即将到来。</div>
        </section>
        <section class="settings-block" data-pane="rule">
          <div class="settings-block-head">
            <h3>Rule</h3>
            <p>全局规则与约束，始终作用于回复。</p>
          </div>
          <div class="settings-placeholder">Rule 编辑即将到来。</div>
        </section>
      </div>
    </div>`;
  }

  if (state.settingsTab === "usage") {
    const agg = state.usageAggregate;
    const bal = state.balanceInfo;
    const balText = bal
      ? `${bal.currency === "CNY" ? "¥" : ""}${escapeHtml(bal.total_balance)} ${escapeHtml(bal.currency)}`
      : state.keyPresent
        ? state.usageBusy
          ? "加载中…"
          : "—"
        : "需先配置 API Key";
    return `
      <div class="settings-stack">
        <header class="settings-page-head">
          <h2>数据管理</h2>
          <p>余额来自 DeepSeek 官方接口；柱状图与请求/Tokens 为本机对话账本（估算消费，非平台账单）。</p>
        </header>
        ${renderUsageRangeSwitch(state.usageRange, state.usageRangeOpen)}
        <div class="usage-summary">
          <div class="usage-metric">
            <div class="usage-metric-label">余额</div>
            <div class="usage-metric-value">${balText}</div>
          </div>
          <div class="usage-metric">
            <div class="usage-metric-label">
              <span class="usage-metric-label-full">本机请求次数</span>
              <span class="usage-metric-label-short">请求次数</span>
            </div>
            <div class="usage-metric-value">${agg ? `${agg.requests} 次` : "—"}</div>
          </div>
          <div class="usage-metric">
            <div class="usage-metric-label">
              <span class="usage-metric-label-full">本机消耗Tokens</span>
              <span class="usage-metric-label-short">消耗Tokens</span>
            </div>
            <div class="usage-metric-value">${agg ? formatTokens(agg.tokens) : "—"}</div>
          </div>
          <div class="usage-metric">
            <div class="usage-metric-label">
              <span class="usage-metric-label-full">本机估算消费</span>
              <span class="usage-metric-label-short">消费</span>
            </div>
            <div class="usage-metric-value">${agg ? formatCny(agg.costCny) : "—"}</div>
          </div>
        </div>
        ${
          state.balanceError
            ? `<p class="hint-inline error-inline">${escapeHtml(state.balanceError)}</p>`
            : ""
        }
        <div class="usage-chart-panel">
          <div class="usage-chart-card">
            <div class="usage-chart-head">
              <h3>
                消费金额（CNY）
                <span class="usage-chart-total">${agg ? formatCny(agg.costCny) : "¥0"}</span>
              </h3>
              <button type="button" class="settings-refresh" data-action="refresh-usage" ${
                state.usageBusy ? "disabled" : ""
              }>刷新</button>
            </div>
            ${
              agg
                ? renderUsageBarChart(agg)
                : `<div class="settings-placeholder">${state.usageBusy ? "加载中…" : "暂无本机用量数据"}</div>`
            }
          </div>
        </div>
      </div>`;
  }

  if (state.settingsTab === "chats") {
    return `
      <div class="settings-stack">
        <div class="settings-cells">
          <div class="settings-cell settings-cell-row">
            <div class="settings-cell-copy">
              <div class="settings-cell-label">导出全部对话</div>
              <p class="settings-cell-hint">打包为 DeepSeek 官方格式 zip，可在官方 demo / 网页端导入。</p>
            </div>
            <div class="settings-cell-actions">
              <button
                type="button"
                class="settings-btn settings-btn-primary"
                data-action="export-history"
                title="导出全部对话"
                ${state.transferBusy ? "disabled" : ""}
              >${state.transferBusy ? "打包中…" : "导出"}</button>
            </div>
          </div>
          <div class="settings-cell settings-cell-row">
            <div class="settings-cell-copy">
              <div class="settings-cell-label">导入对话</div>
              <p class="settings-cell-hint">读取官方 zip 归档；确认后会替换本机全部对话。</p>
            </div>
            <div class="settings-cell-actions">
              <button
                type="button"
                class="settings-btn"
                data-action="import-history"
                title="导入对话"
                ${state.importBusy ? "disabled" : ""}
              >${state.importBusy ? "导入中…" : "导入"}</button>
              <input
                type="file"
                data-role="import-input"
                accept=".zip,application/zip"
                hidden
              />
            </div>
          </div>
          <div class="settings-cell settings-cell-row">
            <div class="settings-cell-copy">
              <div class="settings-cell-label">删除全部对话</div>
              <p class="settings-cell-hint">清除本机全部对话；密钥、设置与用量账本会保留。</p>
            </div>
            <div class="settings-cell-actions">
              <button
                type="button"
                class="settings-btn settings-btn-danger"
                data-action="delete-all-open"
                title="删除全部对话"
              >删除</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  if (state.settingsTab === "language") {
    return `
      <div class="settings-stack">
        <div class="settings-cells">
          <div class="settings-cell settings-cell-row">
            <div class="settings-cell-copy">
              <div class="settings-cell-label">语言</div>
              <p class="settings-cell-hint">当前仅提供简体中文，后续会开放更多语言。</p>
            </div>
            <div class="settings-cell-actions">
              <span class="settings-inline-value">简体中文</span>
            </div>
          </div>
        </div>
      </div>`;
  }

  if (state.settingsTab === "font") {
    const scales: Array<{ id: FontScale; label: string }> = [
      { id: "sm", label: "小" },
      { id: "md", label: "标准" },
      { id: "lg", label: "大" },
    ];
    return `
      <div class="settings-stack">
        <div class="settings-cells">
          <div class="settings-cell">
            <div class="settings-cell-label">字体大小</div>
            <p class="settings-cell-hint">调整对话与设置页的正文字号。</p>
            <div class="settings-choice-row" role="radiogroup" aria-label="字体大小">
              ${scales
                .map(
                  (s) => `<button
                    type="button"
                    role="radio"
                    class="settings-choice ${state.settings.fontScale === s.id ? "active" : ""}"
                    aria-checked="${state.settings.fontScale === s.id}"
                    data-action="font-scale"
                    data-id="${s.id}"
                  >${s.label}</button>`,
                )
                .join("")}
            </div>
          </div>
        </div>
      </div>`;
  }

  if (state.settingsTab === "personalization") {
    return `
      <div class="settings-stack">
        <div class="settings-cells">
          <div
            class="settings-cell settings-cell-row settings-toggle-cell"
            role="switch"
            tabindex="0"
            aria-checked="${state.settings.autoCollapseThinking}"
            data-action="toggle-auto-collapse"
          >
            <div class="settings-cell-copy">
              <div class="settings-cell-label">思考内容自动折叠</div>
              <p class="settings-cell-hint">启用后，思考完毕自动折叠思考链。</p>
            </div>
            <span class="settings-switch ${state.settings.autoCollapseThinking ? "is-on" : ""}" aria-hidden="true">
              <span class="settings-switch-knob"></span>
            </span>
          </div>
        </div>
      </div>`;
  }

  if (state.settingsTab === "theme") {
    const themes: Array<{ id: ThemeMode; label: string; icon: string }> = [
      { id: "light", label: "浅色", icon: themeLightIconSvg() },
      { id: "dark", label: "深色", icon: themeDarkIconSvg() },
      { id: "system", label: "跟随系统", icon: themeSystemIconSvg() },
    ];
    return `
      <div class="settings-stack">
        <div class="settings-cells">
          <div class="settings-cell">
            <div class="settings-cell-label">主题</div>
            <p class="settings-cell-hint">切换浅色 / 深色，或跟随系统外观。</p>
            <div class="settings-theme-options" role="radiogroup" aria-label="主题">
              ${themes
                .map(
                  (t) => `<button
                    type="button"
                    role="radio"
                    class="settings-theme-option ${state.settings.theme === t.id ? "active" : ""}"
                    aria-checked="${state.settings.theme === t.id}"
                    data-action="theme-mode"
                    data-id="${t.id}"
                  >${t.icon}<span>${t.label}</span></button>`,
                )
                .join("")}
            </div>
          </div>
        </div>
      </div>`;
  }

  return `
    <div class="settings-stack">
      <div class="settings-cells about-copy">
        <div class="settings-cell">
          <div class="settings-cell-label">声明</div>
          <p>DeepReplica 为非官方客户端，与 DeepSeek 官方无隶属关系。</p>
          <p>对话内容与 API Key 仅加密保存在本机 IndexedDB，不会上传到应用服务器。</p>
          <p>「数据管理」中的柱状图与请求/Tokens 来自本机对话账本；消费金额为按公开单价估算。余额来自 DeepSeek 官方 <code>/user/balance</code> 接口。清除全部对话请使用「对话管理」。</p>
          <p>完整平台账单与明细请以开放平台为准：${escapeHtml(PLATFORM_USAGE_URL)}</p>
        </div>
      </div>
    </div>`;
}
