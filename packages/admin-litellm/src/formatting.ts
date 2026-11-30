import {normalizeGatewayUsagePurpose} from "./normalizers.ts";
export type LiteLlmDataSource = {
  provider: "litellm";
  mode: "admin-api";
  fetchedAt: string;
  endpoints: string[];
  range?: {
    from: string;
    to: string;
  };
};

export function liteLlmDataSource(endpoints: string[], range?: LiteLlmDataSource["range"]): LiteLlmDataSource {
  return {
    provider: "litellm",
    mode: "admin-api",
    fetchedAt: new Date().toISOString(),
    endpoints,
    ...(range ? { range } : {})
  };
}

export function normalizeLiteLlmKeys(value: unknown[]) {
  return value.map(normalizeLiteLlmKey).filter((key) => key.id);
}

export function normalizeLiteLlmKey(value: unknown) {
  const row = normalizeUnknownObject(value);
  const tokenHash = readString(row.token_hash ?? row.key_hash ?? row.api_key ?? row.token_id ?? row.key ?? row.token);
  const metadata = normalizeUnknownObject(row.metadata);
  const workspaceMetadata = normalizeUnknownObject(metadata.workspace);
  const monthlyBudgetPercent = readNumber(workspaceMetadata.monthlyBudgetPercent ?? metadata.monthlyBudgetPercent) || 100;
  const blocked = row.blocked === true;

  return {
    id: tokenHash,
    name: readString(row.key_alias ?? row.key_name).trim() || "Frontier Workspace key",
    tokenPrefix: tokenHash.slice(0, 10),
    tokenLast4: tokenHash.slice(-4),
    environment: "live" as const,
    status: readString(row.status) || "active",
    accessStatus: blocked ? "suspended" : "active",
    accessReason: blocked ? "blocked" : undefined,
    externalOrgId: readOptionalString(row.organization_id ?? row.org_id),
    externalTeamId: readOptionalString(row.team_id),
    externalUserId: readOptionalString(row.user_id ?? row.user),
    externalAppId: readOptionalString(metadata.externalAppId),
    allowedModels: readStringArray(row.models),
    requestLimitPerMinute: readNumber(row.rpm_limit ?? row.rpmLimit),
    tokensPerMinute: readNumber(row.tpm_limit ?? row.tpmLimit),
    monthlyBudgetUsd: readNumber(row.max_budget ?? row.maxBudget),
    spendUsd: readNumber(row.spend),
    budgetId: readOptionalString(row.budget_id ?? row.budgetId),
    budgetDuration: readOptionalString(row.budget_duration ?? row.key_budget_duration ?? row.budgetDuration),
    budgetResetAt: readOptionalString(row.budget_reset_at ?? row.budgetResetAt),
    monthlyBudgetPercent,
    usagePurpose: normalizeGatewayUsagePurpose(workspaceMetadata.usagePurpose),
    expiresAt: readOptionalString(row.expires),
    lastUsedAt: readOptionalString(
      row.last_active ?? row.lastActive ?? row.last_used_at ?? row.lastUsedAt ?? row.last_used
    ),
    createdAt: readString(row.created_at ?? row.createdAt),
    metadata
  };
}

export function normalizeLiteLlmUserLimit(userId: string, value: unknown) {
  const row = liteLlmUserInfoObject(value);

  return {
    id: `litellm:user:${userId}`,
    userId,
    status: row.blocked === true ? "disabled" : "active",
    allowedModels: readStringArray(row.models),
    requestLimitPerMinute: readNumber(row.rpm_limit ?? row.rpmLimit),
    tokensPerMinute: readNumber(row.tpm_limit ?? row.tpmLimit),
    monthlyBudgetUsd: readNumber(row.max_budget ?? row.maxBudget),
    spendUsd: readNumber(row.spend),
    createdAt: readString(row.created_at ?? row.createdAt),
    updatedAt: readString(row.updated_at ?? row.updatedAt)
  };
}

export function liteLlmUserInfoObject(value: unknown): Record<string, unknown> {
  const row = normalizeUnknownObject(value);
  const userInfo = normalizeUnknownObject(row.user_info);
  return Object.keys(userInfo).length > 0 ? userInfo : row;
}

export function normalizeLiteLlmSpendRequests(logs: unknown[]) {
  return logs.map((log) => {
    const row = normalizeUnknownObject(log);
    const totalTokens = readNumber(row.total_tokens);

    return {
      id: readString(row.request_id),
      request_id: readString(row.request_id),
      token_id: readString(row.api_key),
      external_user_id: readString(row.user),
      provider: providerForModel(readString(row.model)),
      model: readString(row.model),
      status: "completed",
      input_tokens: readNumber(row.prompt_tokens),
      output_tokens: readNumber(row.completion_tokens),
      cached_input_tokens: 0,
      cache_write_input_tokens: 0,
      reasoning_output_tokens: Math.max(0, totalTokens - readNumber(row.prompt_tokens) - readNumber(row.completion_tokens)),
      billable_units: totalTokens,
      estimated_cost_usd: readNumber(row.spend),
      latency_ms: 0,
      created_at: readString(row.startTime),
      completed_at: readString(row.endTime)
    };
  });
}

export function readLiteLlmDataArray(value: unknown) {
  const row = normalizeUnknownObject(value);
  if (Array.isArray(row.data)) {
    return row.data;
  }
  if (Array.isArray(row.models)) {
    return row.models;
  }
  if (Array.isArray(value)) {
    return value;
  }
  return [];
}

function providerForModel(model: string) {
  if (model.startsWith("tencent-")) {
    return "tencent-tokenhub-intl";
  }
  if (model.startsWith("aws-") || model.includes("bedrock")) {
    return "aws-bedrock";
  }
  if (model.startsWith("openai") || model.startsWith("gpt-")) {
    return "openai";
  }
  return "litellm";
}

function readStringArray(value: unknown) {
  if (Array.isArray(value)) {
    return value.map((item) => readString(item).trim()).filter(Boolean);
  }

  try {
    const parsed = JSON.parse(readString(value)) as unknown;
    return Array.isArray(parsed) ? parsed.map((item) => readString(item).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function readString(value: unknown) {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function readOptionalString(value: unknown) {
  const text = readString(value).trim();
  return text.length > 0 ? text : undefined;
}

function readNumber(value: unknown) {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : 0;
}

function normalizeUnknownObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
