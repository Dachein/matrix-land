export class EntraIdentityError extends Error {
  readonly status: number;
  constructor(status: number, code: string) { super(code); this.name = "EntraIdentityError"; this.status = status; }
}
export type EntraConfig = Readonly<{
  tenantId: string; clientId: string; clientSecret: string;
  authority: string; redirectUri: string; scopes: string;
}>;
export const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const authorityHosts = new Set(["login.microsoftonline.com", "login.microsoftonline.us", "login.partner.microsoftonline.cn"]);

/** Tenant-specific confidential-client configuration, resolved only by a trusted host. */
export function resolveEntraConfig(input: {
  tenantId?: string; clientId?: string; clientSecret?: string;
  authority?: string; redirectUri?: string; scopes?: string;
}): EntraConfig {
  const tenantId = input.tenantId?.trim().toLowerCase() ?? "";
  const clientId = input.clientId?.trim().toLowerCase() ?? "";
  const clientSecret = input.clientSecret?.trim() ?? "";
  if (!guidPattern.test(tenantId) || !guidPattern.test(clientId) || !clientSecret || clientSecret.length > 8192) {
    throw new EntraIdentityError(503, "entra_oauth_not_configured");
  }
  let authority: URL, redirectUri: URL;
  try {
    authority = new URL((input.authority?.trim() || `https://login.microsoftonline.com/${tenantId}`).replace(/\/+$/, "").replace(/\/v2\.0$/, ""));
    redirectUri = new URL(input.redirectUri ?? "");
  } catch { throw new EntraIdentityError(503, "entra_configuration_invalid"); }
  if (authority.protocol !== "https:" || !authorityHosts.has(authority.hostname) || authority.port
    || authority.username || authority.password || authority.search || authority.hash
    || authority.pathname.toLowerCase() !== `/${tenantId}`) {
    throw new EntraIdentityError(503, "entra_authority_invalid");
  }
  if ((redirectUri.protocol !== "https:" && !(redirectUri.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(redirectUri.hostname)))
    || redirectUri.username || redirectUri.password || redirectUri.hash) {
    throw new EntraIdentityError(503, "entra_redirect_invalid");
  }
  const scopes = [...new Set((input.scopes?.trim() || "openid profile email").split(/\s+/))];
  if (!scopes.includes("openid") || scopes.join(" ").length > 2048 || scopes.some(scope => !/^[\x21\x23-\x5B\x5D-\x7E]+$/.test(scope))) {
    throw new EntraIdentityError(503, "entra_identity_scopes_invalid");
  }
  authority.pathname = `/${tenantId}`;
  return Object.freeze({ tenantId, clientId, clientSecret, authority: authority.toString(), redirectUri: redirectUri.toString(), scopes: scopes.join(" ") });
}
