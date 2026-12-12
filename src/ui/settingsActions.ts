import { verifyApiKey } from "../api/balance";
import { saveSettings } from "../store/settings";
import { clearApiKeyDraft, maskApiKey, readApiKeyDraft } from "./apiKeyField";
import type { ActionHost } from "./appTypes";
import { saveApiKey } from "../vault/keyVault";

/** Validates and persists API settings (key verify + base URL). */
export async function saveSettingsAction(host: ActionHost): Promise<void> {
  if (host.state.settingsSaving) {
    return;
  }
  const panel = host.root.querySelector<HTMLElement>('[data-role="settings-panel"]');
  const keyInput = panel?.querySelector<HTMLInputElement>('input[name="apiKey"]');
  const baseInput = panel?.querySelector<HTMLInputElement>('input[name="apiBase"]');
  const saveBtn = panel?.querySelector<HTMLButtonElement>('[data-action="save-settings"]');
  const formError = panel?.querySelector<HTMLElement>('[data-role="settings-form-error"]');
  const rawKey = readApiKeyDraft();
  const nextBase = (baseInput?.value.trim() || host.state.settings.apiBase).replace(/\/$/, "");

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
    host.state.settingsSaving = true;
    host.state.status = "正在校验 API Key…";
    host.state.error = "";
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "校验中…";
    }
    const check = await verifyApiKey(nextBase, rawKey);
    if (!check.ok) {
      host.state.settingsSaving = false;
      host.state.status = "";
      host.state.error = check.message;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = "保存";
      }
      showFormError(check.message);
      const statusLine = host.root.querySelector<HTMLElement>(".status-line");
      if (statusLine) {
        statusLine.textContent = check.message;
        statusLine.classList.add("error");
      }
      return;
    }
  }

  host.state.settings = { ...host.state.settings, apiBase: nextBase };
  await saveSettings(host.state.settings);
  if (rawKey) {
    await saveApiKey(rawKey);
    host.state.keyPresent = true;
    host.state.apiKeyPreview = maskApiKey(rawKey);
  }
  clearApiKeyDraft();
  host.state.settingsSaving = false;
  host.state.status = rawKey ? "设置已保存，API Key 校验通过" : "设置已保存";
  host.state.error = "";
  host.render();
}
