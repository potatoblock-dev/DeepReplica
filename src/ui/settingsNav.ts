import type {
  SettingsNavItem,
  SettingsNavTab,
  SettingsTab,
} from "./appTypes";
import { settingsNavIconSvg } from "./icons";

export const PLATFORM_USAGE_URL = "https://platform.deepseek.com/usage";

/** Official-style settings groups with small section labels. */
export const SETTINGS_GROUPS: Array<{ label: string; items: SettingsNavItem[] }> = [
  {
    label: "账户",
    items: [
      { kind: "tab", id: "api", label: "API", icon: "key" },
      { kind: "tab", id: "usage", label: "数据管理", icon: "data" },
      { kind: "tab", id: "chats", label: "对话管理", icon: "chats" },
    ],
  },
  {
    label: "应用",
    items: [
      { kind: "tab", id: "prompts", label: "提示词", icon: "prompts" },
      { kind: "tab", id: "personalization", label: "个性化", icon: "user" },
      { kind: "tab", id: "theme", label: "主题", icon: "theme" },
      { kind: "tab", id: "language", label: "语言", icon: "globe" },
      { kind: "tab", id: "font", label: "字体大小", icon: "type" },
    ],
  },
  {
    label: "关于",
    items: [
      {
        kind: "link",
        label: "deepseek开放平台",
        href: PLATFORM_USAGE_URL,
        icon: "external",
      },
      { kind: "tab", id: "about", label: "声明", icon: "info" },
    ],
  },
];

export const SETTINGS_TABS: Array<{ id: SettingsTab; label: string }> =
  SETTINGS_GROUPS.flatMap((group) =>
    group.items
      .filter((item): item is SettingsNavTab => item.kind === "tab")
      .map((item) => ({ id: item.id, label: item.label })),
  );

export const SETTINGS_TAB_IDS = new Set<SettingsTab>(SETTINGS_TABS.map((t) => t.id));

/** Renders the grouped settings sidebar list (DeepSeek-style icon rows). */
export function renderSettingsNavList(activeId: SettingsTab): string {
  return SETTINGS_GROUPS.map((group) => {
    const items = group.items
      .map((item) => {
        const icon = settingsNavIconSvg(item.icon);
        if (item.kind === "link") {
          return `<a
            class="settings-nav-item settings-nav-link"
            href="${item.href}"
            target="_blank"
            rel="noopener noreferrer"
            title="${item.label}"
          >${icon}<span class="settings-nav-label">${item.label}</span></a>`;
        }
        return `<button
          type="button"
          class="settings-nav-item ${activeId === item.id ? "active" : ""}"
          data-action="settings-tab"
          data-id="${item.id}"
        >${icon}<span class="settings-nav-label">${item.label}</span></button>`;
      })
      .join("");
    return `<div class="settings-nav-group">
      <div class="settings-nav-group-label">${group.label}</div>
      <div class="settings-nav-group-items">${items}</div>
    </div>`;
  }).join("");
}
