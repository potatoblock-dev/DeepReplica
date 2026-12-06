import { getActivePath, type Conversation } from "../store/conversations";
import type { AppState } from "./appTypes";
import { renderComposer } from "./composer";
import { escapeHtml } from "./escape";
import { historyIcon, plusIcon, settingsIcon } from "./icons";
import { renderPathMessage } from "./messages";

/** Maps a conversation timestamp to a DeepSeek-style sidebar date group. */
export function groupLabel(ts: number): string {
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  if (ts >= startToday) {
    return "今天";
  }
  if (ts >= startYesterday) {
    return "昨天";
  }
  return "更早";
}

/** Builds the sidebar conversation list HTML, grouped by day. */
export function renderConversationList(state: Pick<AppState, "conversations" | "activeId" | "renamingId">): string {
  if (state.conversations.length === 0) {
    return `<div class="hint-inline" style="padding:8px">暂无历史对话</div>`;
  }
  let lastGroup = "";
  return state.conversations
    .map((c) => {
      const group = groupLabel(c.updatedAt);
      const heading =
        group !== lastGroup
          ? ((lastGroup = group), `<div class="group-label">${group}</div>`)
          : "";
      if (state.renamingId === c.id) {
        return `${heading}
          <div class="conversation-item ${c.id === state.activeId ? "active" : ""} renaming">
            <input
              class="title-input"
              data-role="rename-input"
              data-id="${c.id}"
              value="${escapeHtml(c.title)}"
              maxlength="80"
            />
            <button type="button" class="delete" data-action="delete" data-id="${c.id}" title="删除">×</button>
          </div>`;
      }
      return `${heading}
          <div class="conversation-item ${c.id === state.activeId ? "active" : ""}">
            <button type="button" class="title" data-action="select" data-id="${c.id}" data-rename-id="${c.id}">${escapeHtml(c.title)}</button>
            <button type="button" class="delete" data-action="delete" data-id="${c.id}" title="删除">×</button>
          </div>`;
    })
    .join("");
}

/** Builds the main chat shell HTML (sidebar + empty/chat main). */
export function renderChatShell(
  state: AppState,
  active: Conversation | null,
  thinkingOpen: Map<string, boolean>,
): string {
  const isEmpty = !active || getActivePath(active).length === 0;
  const shellClass = [
    "app-shell",
    state.sidebarCollapsed ? "sidebar-collapsed" : "",
    state.sidebarOpen ? "sidebar-open" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const path = active ? getActivePath(active) : [];
  const composer = renderComposer({
    settings: state.settings,
    streaming: state.streaming,
    paramsPanelOpen: state.paramsPanelOpen,
    lastPromptTokens: state.lastPromptTokens,
    contextUsageExpanded: state.contextUsageExpanded,
    error: state.error,
    status: state.status,
    pendingAttachments: state.pendingAttachments,
    pathMessages: path,
  });
  return `
      <div class="${shellClass}">
        ${
          state.sidebarOpen
            ? `<div class="drawer-mask" data-action="close-history" aria-hidden="true"></div>`
            : ""
        }
        <aside class="sidebar" aria-label="对话列表">
          <div class="sidebar-top">
            <div class="brand">DeepReplica</div>
            <button type="button" class="icon-btn" data-action="close-history" title="关闭对话列表" aria-label="关闭对话列表">✕</button>
          </div>
          <button type="button" class="new-chat" data-action="new" title="开启新对话">
            ${plusIcon()}<span>开启新对话</span>
          </button>
          <div class="conversation-list">${renderConversationList(state)}</div>
          <div class="sidebar-footer">
            <button type="button" class="settings-entry" data-action="open-settings" title="设置">
              ${settingsIcon()}<span>设置</span>
            </button>
          </div>
        </aside>
        <section class="main ${isEmpty ? "is-empty" : ""}">
          <header class="main-topbar">
            <button
              type="button"
              class="history-btn"
              data-action="open-history"
              title="对话列表"
              aria-label="对话列表"
            >${historyIcon()}</button>
            <button
              type="button"
              class="icon-btn new-chat-top"
              data-action="new"
              title="开启新对话"
              aria-label="开启新对话"
            >${plusIcon()}</button>
          </header>
          ${
            isEmpty
              ? `<div class="empty-wrap">
                  <h1 class="greeting">今天有什么可以帮到你？</h1>
                  <div class="composer-dock">${composer}</div>
                </div>`
              : `<div class="messages" data-role="messages">
                  <div class="messages-inner">
                    ${path
                      .map((m, index) =>
                        renderPathMessage(active!, m, index, path, {
                          streaming: state.streaming,
                          editingMessageId: state.editingMessageId,
                          thinkingOpen,
                        }),
                      )
                      .join("")}
                  </div>
                </div>
                <div class="composer-dock">${composer}</div>`
          }
        </section>
      </div>
    `;
}
