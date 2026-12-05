export type BalanceInfo = {
  currency: "CNY" | "USD" | string;
  total_balance: string;
  granted_balance?: string;
  topped_up_balance?: string;
};

export type UserBalance = {
  is_available: boolean;
  balance_infos: BalanceInfo[];
};

/** Fetches the DeepSeek account balance with the stored API key (BYOK). */
export async function fetchUserBalance(apiBase: string, apiKey: string): Promise<UserBalance> {
  const base = apiBase.replace(/\/$/, "");
  const response = await fetch(`${base}/user/balance`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
  });
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`余额查询失败 ${response.status}: ${errText.slice(0, 200)}`);
  }
  return (await response.json()) as UserBalance;
}

/** Result of validating a candidate API key before persisting it. */
export type ApiKeyCheck = { ok: true } | { ok: false; message: string };

type ProbeOutcome =
  | { kind: "ok" }
  | { kind: "unauthorized" }
  | { kind: "missing" }
  | { kind: "http"; status: number; text: string }
  | { kind: "network" };

/** Sends one authenticated GET probe, classifying transport vs auth failures. */
async function probeEndpoint(url: string, key: string): Promise<ProbeOutcome> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${key}`,
      },
    });
  } catch {
    return { kind: "network" };
  }
  if (response.ok) {
    return { kind: "ok" };
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: "unauthorized" };
  }
  if (response.status === 404 || response.status === 405) {
    return { kind: "missing" };
  }
  const text = await response.text().catch(() => "");
  return { kind: "http", status: response.status, text: text.slice(0, 160) };
}

/**
 * Verifies an API key before it is persisted.
 *
 * Uses GET /user/balance first (free, no tokens spent); when a custom base URL
 * lacks that route it falls back to GET /models. Key material only travels in
 * the Authorization header — it is never logged.
 */
export async function verifyApiKey(apiBase: string, apiKey: string): Promise<ApiKeyCheck> {
  const base = apiBase.replace(/\/$/, "");
  const key = apiKey.trim();
  if (!key) {
    return { ok: false, message: "请输入 API Key" };
  }

  const balance = await probeEndpoint(`${base}/user/balance`, key);
  if (balance.kind === "ok") {
    return { ok: true };
  }
  if (balance.kind === "unauthorized") {
    return {
      ok: false,
      message: "API Key 无效或已失效（401），未保存。请核对后重试",
    };
  }

  // Custom OpenAI-compatible bases may not expose /user/balance.
  const needFallback =
    balance.kind === "missing" || balance.kind === "network";
  const fallback = needFallback ? await probeEndpoint(`${base}/models`, key) : null;
  if (fallback?.kind === "ok") {
    return { ok: true };
  }
  if (fallback?.kind === "unauthorized") {
    return {
      ok: false,
      message: "API Key 无效或已失效（401），未保存。请核对后重试",
    };
  }
  if (balance.kind === "network" && fallback?.kind === "network") {
    return {
      ok: false,
      message: "无法连接 API 地址，请检查网络或「API 根地址」是否正确",
    };
  }
  if (balance.kind === "missing" && fallback?.kind === "missing") {
    return {
      ok: false,
      message: "该地址没有 /user/balance 或 /models 接口，请检查「API 根地址」",
    };
  }

  const http = [balance, fallback].find(
    (p): p is Extract<ProbeOutcome, { kind: "http" }> => p?.kind === "http",
  );
  if (http) {
    return {
      ok: false,
      message: `API Key 校验失败（${http.status}）：${http.text || "未知错误"}`,
    };
  }
  return { ok: false, message: "API Key 校验失败，请稍后重试" };
}

/** Picks the preferred balance row (CNY first) for display. */
export function pickBalance(balance: UserBalance | null): BalanceInfo | null {
  if (!balance?.balance_infos?.length) {
    return null;
  }
  return (
    balance.balance_infos.find((b) => b.currency === "CNY") ?? balance.balance_infos[0] ?? null
  );
}
