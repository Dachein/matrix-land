import {type PluginContext,type Transport} from "./ports.ts";
import {normalizeLiteLlmKeys} from "./formatting.ts";
import {DEFAULT_LLM_GATEWAY_TPM_LIMIT,LLM_GATEWAY_RATE_LIMIT_REPAIR_VERSION,shouldRepairLlmGatewayTpmLimit} from "./limits.ts";
export async function syncLiteLlmTokenBudgetsForUser<TContext extends PluginContext>(
  context: TContext,
  liteUserId: string,
  monthlyBudgetUsd: number,
  deps: Pick<Transport<TContext>, "adminJson">
) {
  const payload = await deps.adminJson<{ keys?: unknown[] }>(
    context,
    `/key/list?user_id=${encodeURIComponent(liteUserId)}&return_full_object=true&size=100`
  );
  const tokens = normalizeLiteLlmKeys(payload.keys ?? [])
    .filter((token) => token.status !== "deleted" && token.status !== "revoked");

  await Promise.all(tokens.map(async (token) => {
    const monthlyBudgetPercent = normalizeMonthlyBudgetPercent(token.monthlyBudgetPercent);
    const tokenMonthlyBudgetUsd = roundMoney(monthlyBudgetUsd * monthlyBudgetPercent / 100);
    const metadata = readRecord(token.metadata);
    const workspaceMetadata = readRecord(metadata.workspace);
    const repairTpm = shouldRepairLlmGatewayTpmLimit(
      token.tokensPerMinute,
      workspaceMetadata.rateLimitRepairVersion
    );

    if (moneyEquals(token.monthlyBudgetUsd, tokenMonthlyBudgetUsd) && !repairTpm) {
      return;
    }

    await deps.adminJson(context, "/key/update", {
      method: "POST",
      body: {
        key: token.id,
        ...(moneyEquals(token.monthlyBudgetUsd, tokenMonthlyBudgetUsd)
          ? {}
          : { max_budget: tokenMonthlyBudgetUsd }),
        ...(repairTpm ? { tpm_limit: DEFAULT_LLM_GATEWAY_TPM_LIMIT } : {}),
        metadata: {
          ...metadata,
          workspace: {
            ...workspaceMetadata,
            monthlyBudgetPercent,
            ...(repairTpm
              ? { rateLimitRepairVersion: LLM_GATEWAY_RATE_LIMIT_REPAIR_VERSION }
              : {})
          }
        }
      }
    });
  }));
}

function normalizeMonthlyBudgetPercent(value: unknown) {
  const percent = readNumber(value) || 100;
  return Math.min(Math.max(percent, 1), 100);
}

function roundMoney(value: number) {
  return Math.round(value * 10_000) / 10_000;
}

function moneyEquals(left: unknown, right: unknown) {
  return Math.abs(readNumber(left) - readNumber(right)) < 0.00005;
}

function readNumber(value: unknown) {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : 0;
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
