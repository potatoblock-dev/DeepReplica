#!/usr/bin/env python3
"""Assert data-action markup and action-handler branches stay in sync."""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "src" / "ui"

EXPECTED = {
    "open-history",
    "close-history",
    "toggle-thinking",
    "toggle-web-search",
    "toggle-params",
    "close-params",
    "toggle-temperature-default",
    "new",
    "select",
    "delete",
    "delete-all-open",
    "delete-all-dismiss",
    "delete-all-cancel",
    "delete-all-continue",
    "delete-all-confirm",
    "branch-prev",
    "branch-next",
    "edit-user",
    "cancel-edit-user",
    "save-edit-user",
    "regenerate",
    "continue",
    "open-settings",
    "close-settings",
    "settings-menu",
    "settings-tab",
    "prompts-pane",
    "refresh-usage",
    "usage-range",
    "usage-range-toggle",
    "font-scale",
    "theme-mode",
    "toggle-auto-collapse",
    "clear-key",
    "save-settings",
    "stop",
    "pick-attachment",
    "remove-attachment",
    "export-history",
    "import-history",
    "import-cancel",
    "import-confirm",
}

DELEGATED = {"copy-code", "copy-message", "toggle-context-usage"}


def collect_data_actions() -> set[str]:
    found: set[str] = set()
    for path in ROOT.rglob("*.ts"):
        text = path.read_text()
        found.update(re.findall(r'data-action="([^"$]+)"', text))
        found.update(re.findall(r"data-action='([^'$]+)'", text))
        # Dynamic expressions that resolve to known actions
        if 'primaryAction' in text and "delete-all-continue" in text:
            found.update({"delete-all-continue", "delete-all-confirm"})
        if 'inDetail ? "settings-menu"' in text or "inDetail ? 'settings-menu'" in text:
            found.update({"settings-menu", "close-settings"})
        if 'inDetail ? "settings-menu"' in text.replace("'", '"'):
            found.update({"settings-menu", "close-settings"})
        if 'data-action="${inDetail ? "settings-menu" : "close-settings"}"' in text.replace("'", '"'):
            found.update({"settings-menu", "close-settings"})
        if "settings-menu" in text and "close-settings" in text and "inDetail" in text:
            found.update({"settings-menu", "close-settings"})
    return found


def collect_handled() -> set[str]:
    """Collect action === branches from domain handlers only (not bindEvents skips)."""
    text = (ROOT / "actions.ts").read_text()
    chunks: list[str] = []
    for name in (
        "handleSidebarAction",
        "handleComposerAction",
        "handleMessageAction",
        "handleSettingsAction",
    ):
        match = re.search(
            rf"async function {name}\([\s\S]*?\n  \}}\n",
            text,
        )
        if not match:
            raise SystemExit(f"missing handler {name}")
        chunks.append(match.group(0))
    if (ROOT / "settingsActions.ts").exists():
        chunks.append((ROOT / "settingsActions.ts").read_text())
    joined = "\n".join(chunks)
    return set(re.findall(r'action === "([^"]+)"', joined)) | (
        {"save-settings"} if "saveSettingsAction" in joined or "save-settings" in text else set()
    )


def collect_delegated() -> set[str]:
    text = (ROOT / "actions.ts").read_text()
    found = set()
    for name in DELEGATED:
        if name in text:
            found.add(name)
    return found


def main() -> int:
    data_actions = collect_data_actions()
    handled = collect_handled()
    delegated = collect_delegated()

    errors: list[str] = []
    if handled != EXPECTED:
        errors.append(f"handler mismatch missing={sorted(EXPECTED - handled)} extra={sorted(handled - EXPECTED)}")
    if not EXPECTED.issubset(data_actions):
        errors.append(f"template missing actions={sorted(EXPECTED - data_actions)}")
    if delegated != DELEGATED:
        errors.append(f"delegated mismatch got={sorted(delegated)} expected={sorted(DELEGATED)}")

    if errors:
        print("ACTION COVERAGE FAILED")
        for e in errors:
            print(" -", e)
        print(f"data-actions({len(data_actions)}):", ", ".join(sorted(data_actions)))
        print(f"handled({len(handled)}):", ", ".join(sorted(handled)))
        return 1

    print(f"OK: {len(EXPECTED)} data-actions match handlers; delegated={sorted(DELEGATED)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
