import { missingConfiguration } from "../../../../../src/shared/requiredConfiguration.ts";
import { mateCollaborationSchema } from "../../../../../src/shared/mateCollaboration.ts";
import { executionRuntimeRequest } from "../../../../../functions/api/mateRuntime/executionClient.ts";
import { signJwt } from "../../auth.ts";
import { readString } from "../../http.ts";
import { type Env, HttpError, type Principal } from "../../types.ts";
import { isRecord } from "../values.ts";

export async function callMateRuntime(
  env: Env,
  principal: Principal,
  mateId: string,
  path: string,
  options: { body?: Record<string, unknown>; method?: "GET" | "POST"; idempotencyKey?: string } = {}
) {
  const { origin, token } = await runtimeAccess(env, principal, false);
  const request = new Request(`${origin}/v1/mates/${encodeURIComponent(mateId)}${path}`, {
    body: options.body ? JSON.stringify(options.body) : undefined,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {})
    },
    method: options.method ?? "GET"
  });
  const response = env.MATE_RUNTIME ? await env.MATE_RUNTIME.fetch(request) : await fetch(request);
  const raw = await response.text();
  let payload: Record<string, unknown>;
  try {
    const value = JSON.parse(raw) as unknown;
    payload = isRecord(value) ? value : {};
  } catch {
    throw new HttpError(502, "mate_runtime_response_invalid");
  }
  if (!response.ok) throw new HttpError(response.status, readString(payload.error) || "mate_runtime_request_failed");
  return payload;
}

export async function readMateCollaboration(env: Env, principal: Principal, mateId: string, taskId: string) {
  const { origin, token } = await runtimeAccess(env, principal, true);
  const binding = env.MATE_RUNTIME;
  const transport: typeof fetch = binding ? async (input, init) => binding.fetch(new Request(input, init)) : fetch;
  const path = `/v1/mates/${encodeURIComponent(mateId)}/tasks/${encodeURIComponent(taskId)}/collaboration`;
  let payload: unknown;
  try {
    payload = await executionRuntimeRequest(origin, token, path, {}, transport);
  } catch (error) {
    if (error instanceof Error && "status" in error) throw new HttpError(Number(error.status), error.message);
    throw error;
  }
  const result = mateCollaborationSchema.safeParse(payload);
  if (!result.success || result.data.requested.mateId !== mateId || result.data.requested.taskId !== taskId) {
    throw new HttpError(502, "mate_runtime_collaboration_invalid");
  }
  return { ...result.data, untrustedEvidence: true };
}

async function runtimeAccess(env: Env, principal: Principal, collaboration: boolean) {
  const secret = env.MATE_RUNTIME_JWT_SECRET?.trim();
  if (!secret || secret.length < 32) throw new HttpError(503, "mate_runtime_jwt_secret_not_configured");
  const orgId = principal.orgId?.trim();
  if (!orgId) throw new HttpError(403, "mate_runtime_org_identity_missing");
  const token = await signJwt({
    typ: "mate_runtime_access",
    aud: "workspace-mate-runtime",
    iss: env.AUTH_ISSUER ?? missingConfiguration("AUTH_ISSUER"),
    sub: principal.sub,
    org_id: orgId,
    email: principal.email,
    caller_kind: "user",
    ...(collaboration ? {
      runtime_mode: "live", department_id: principal.departmentId, department_path: principal.departmentPath
    } : {}),
    scopes: collaboration ? ["mate:invoke"] : ["mate:invoke", "mate:preferences"],
    exp: Math.floor(Date.now() / 1000) + (collaboration ? 60 : 300)
  }, secret);
  const configured = env.MATE_RUNTIME_URL?.trim();
  if (!env.MATE_RUNTIME && !configured) throw new HttpError(503, "mate_runtime_preview_not_configured");
  const origin = configured ? safeMateRuntimeOrigin(configured) : "https://mate-runtime.internal";
  return {origin, token};
}

function safeMateRuntimeOrigin(value: string) {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
    if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.pathname !== "/" || url.search || url.hash || url.username || url.password) throw new Error();
    return url.origin;
  } catch {
    throw new HttpError(503, "mate_runtime_url_invalid");
  }
}
