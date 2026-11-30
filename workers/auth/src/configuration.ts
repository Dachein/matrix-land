import { EntraIdentityError, resolveEntraConfig } from "../../../packages/identity-entra/src/index.ts";
import { type Env, HttpError } from "./types.ts";
import { readOptionalString } from "./values.ts";

// Resolve Auth configuration and TTLs at the operation boundary.
export function issuer(env: Env) {
  return (env.AUTH_ISSUER || requireConfiguration("AUTH_ISSUER")).replace(/\/$/, "");
}

export function authPublicUrl(env: Env) {
  return (env.AUTH_PUBLIC_URL || env.PORTAL_URL || issuer(env)).replace(/\/+$/, "");
}

export function authPublicUrlFromRequest(request: Request) {
  const origin = request.headers.get("x-workspace-public-origin");
  return (origin || new URL(request.url).origin).replace(/\/+$/, "");
}

export function isEntraAuthConfigured(env: Env) {
  try { requireEntraAuthConfig(env); return true; } catch { return false; }
}

export function requireEntraAuthConfig(env: Env) {
  if (!env.ENTRA_TENANT_ID?.trim() || !env.ENTRA_CLIENT_ID?.trim() || !env.ENTRA_CLIENT_SECRET?.trim()) {
    throw new HttpError(503, "entra_oauth_not_configured");
  }
  try {
    return resolveEntraConfig({
      authority: env.ENTRA_AUTHORITY,
      clientId: env.ENTRA_CLIENT_ID,
      clientSecret: env.ENTRA_CLIENT_SECRET,
      redirectUri: readOptionalString(env.ENTRA_REDIRECT_URI) ?? new URL("/auth/entra/callback", authPublicUrl(env)).toString(),
      scopes: env.ENTRA_SCOPES,
      tenantId: env.ENTRA_TENANT_ID
    });
  } catch (error) {
    if (error instanceof EntraIdentityError) throw new HttpError(error.status, error.message);
    throw error;
  }
}

export function getSessionTtlSeconds(env: Env) {
  const parsed = Number.parseInt(env.SESSION_TTL_SECONDS ?? "604800", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 604800;
}

export function configuredMcpIdleTtlSeconds(env: Env) {
  const parsed = Number.parseInt(env.MCP_IDLE_TTL_SECONDS ?? "604800", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 604800;
}

export function mcpOAuthAccessTokenTtlSeconds(env: Env) {
  const parsed = Number.parseInt(env.MCP_ACCESS_TOKEN_TTL_SECONDS ?? "", 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.min(parsed, 24 * 60 * 60);
  }
  return 60 * 60;
}

export function authCodeTtlSeconds(env: Env) {
  const parsed = Number.parseInt(env.AUTH_CODE_TTL_SECONDS ?? "", 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }

  return 300;
}

export function resourceTokenTtlSeconds(env: Env) {
  const parsed = Number.parseInt(env.RESOURCE_TOKEN_TTL_SECONDS ?? "", 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }

  return 300;
}

function requireConfiguration(name: string): never { throw new HttpError(503, `${name.toLowerCase()}_not_configured`); }
