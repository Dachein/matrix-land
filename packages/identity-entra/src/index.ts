import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JWK } from "jose";
import { EntraIdentityError, guidPattern, resolveEntraConfig, type EntraConfig } from "./config.ts";
import { readProviderJson, withDeadline, type EntraTransport } from "./transport.ts";
export { EntraIdentityError, resolveEntraConfig, type EntraConfig } from "./config.ts";
export type { EntraTransport } from "./transport.ts";

export const entraIdentityManifest = Object.freeze({
  id: "entra", version: "0.1.0", apiVersion: 1, kind: "identity",
  provider: "microsoft_entra_id", execution: "trusted-in-process",
  capabilities: ["authorization-url", "authorization-code-exchange", "verified-identity"],
  accountPolicy: "host-explicit-link", sessionPolicy: "host-owned"
} as const);
export type VerifiedEntraIdentity = Readonly<{
  provider: "microsoft_entra_id"; providerSubject: string; tenantId: string; objectId: string;
}>;
const challengeValue = /^[A-Za-z0-9_-]{32,128}$/;
const verifierValue = /^[A-Za-z0-9._~-]{43,128}$/;

/** Provider proof only. Account linking, allowlists, roles and sessions belong to the host. */
export function createEntraIdentityProvider(input: EntraConfig, ports: EntraTransport = { fetcher: (url, init) => fetch(url, init) }) {
  const config = resolveEntraConfig(input);
  const issuer = `${config.authority}/v2.0`;
  async function verify(idToken: string, nonce: string, signal: AbortSignal): Promise<VerifiedEntraIdentity> {
    if (!challengeValue.test(nonce)) throw new EntraIdentityError(401, "invalid_id_token_nonce");
    if (typeof idToken !== "string" || idToken.length > 65536 || idToken.split(".").length !== 3) throw new EntraIdentityError(401, "malformed_id_token");
    let header;
    try { header = decodeProtectedHeader(idToken); } catch { throw new EntraIdentityError(401, "malformed_id_token"); }
    if (header.alg !== "RS256" || header.jwk || header.jku || header.x5u) throw new EntraIdentityError(401, "invalid_id_token_algorithm");
    if (typeof header.kid !== "string" || !header.kid || header.kid.length > 256) throw new EntraIdentityError(401, "missing_id_token_key_id");
    const discovery = await readProviderJson(ports, `${config.authority}/v2.0/.well-known/openid-configuration`, signal, "entra_discovery_unavailable", 65536);
    if (discovery.issuer !== issuer) throw new EntraIdentityError(502, "entra_discovery_issuer_invalid");
    let jwksUrl: URL;
    try { jwksUrl = new URL(String(discovery.jwks_uri)); } catch { throw new EntraIdentityError(502, "entra_jwks_unavailable"); }
    if (jwksUrl.origin !== new URL(config.authority).origin || jwksUrl.username || jwksUrl.password || jwksUrl.hash
      || ![`/${config.tenantId}/discovery/v2.0/keys`, "/common/discovery/v2.0/keys"].includes(jwksUrl.pathname)
      || [...jwksUrl.searchParams].some(([key, value]) => key !== "appid" || value !== config.clientId)) {
      throw new EntraIdentityError(502, "entra_jwks_uri_invalid");
    }
    const jwks = await readProviderJson(ports, jwksUrl.toString(), signal, "entra_jwks_unavailable", 262144);
    if (!Array.isArray(jwks.keys) || jwks.keys.length > 100) throw new EntraIdentityError(502, "entra_jwks_unavailable");
    const keys = jwks.keys.filter((key): key is JWK => key && typeof key === "object" && key.kty === "RSA" && key.d === undefined
      && (key.issuer === undefined || (typeof key.issuer === "string" && key.issuer.replace("{tenantid}", config.tenantId) === issuer)));
    try {
      const now = (ports.now ?? Date.now)();
      const { payload } = await jwtVerify(idToken, createLocalJWKSet({ keys }), {
        algorithms: ["RS256"], issuer, audience: config.clientId, clockTolerance: 60,
        currentDate: new Date(now), requiredClaims: ["exp", "iat", "sub", "nonce", "tid", "oid", "ver"]
      });
      if (typeof payload.exp !== "number" || payload.exp <= now / 1000) throw new EntraIdentityError(401, "id_token_expired");
      if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat) || payload.iat > now / 1000 + 60) throw new EntraIdentityError(401, "id_token_not_active");
      if (payload.nonce !== nonce) throw new EntraIdentityError(401, "invalid_id_token_nonce");
      if (payload.tid !== config.tenantId) throw new EntraIdentityError(401, "invalid_id_token_tenant");
      if (payload.ver !== "2.0" || typeof payload.sub !== "string" || !payload.sub || typeof payload.oid !== "string" || !guidPattern.test(payload.oid)) throw new EntraIdentityError(401, "missing_entra_identity");
      if ((Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== config.clientId)
        || (payload.azp !== undefined && payload.azp !== config.clientId)) throw new EntraIdentityError(401, "invalid_id_token_authorized_party");
      return Object.freeze({ provider: "microsoft_entra_id", providerSubject: `${config.tenantId}:${payload.oid}`, tenantId: config.tenantId, objectId: payload.oid });
    } catch (error) {
      if (error instanceof EntraIdentityError) throw error;
      throw new EntraIdentityError(401, "invalid_id_token");
    }
  }
  return {
    manifest: entraIdentityManifest,
    async authorizationUrl(input: { state: string; nonce: string; verifier: string; selectAccount?: boolean }) {
      if (!challengeValue.test(input.state) || !challengeValue.test(input.nonce) || !verifierValue.test(input.verifier)) throw new EntraIdentityError(400, "invalid_oauth_challenge");
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.verifier)));
      const challenge = btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const url = new URL(`${config.authority}/oauth2/v2.0/authorize`);
      url.search = new URLSearchParams({ client_id: config.clientId, response_type: "code", redirect_uri: config.redirectUri,
        response_mode: "query", scope: config.scopes, state: input.state, nonce: input.nonce, code_challenge: challenge, code_challenge_method: "S256",
        ...(input.selectAccount ? { prompt: "select_account" } : {}) }).toString();
      return url.toString();
    },
    verifyIdToken(idToken: string, nonce: string) { return withDeadline(ports, signal => verify(idToken, nonce, signal)); },
    authenticate(input: { code: string; verifier: string; nonce: string }) {
      if (!input.code || input.code.length > 8192 || !verifierValue.test(input.verifier) || !challengeValue.test(input.nonce)) throw new EntraIdentityError(400, "invalid_oauth_exchange");
      return withDeadline(ports, async signal => {
        const body = new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, code: input.code,
          code_verifier: input.verifier, grant_type: "authorization_code", redirect_uri: config.redirectUri });
        const token = await readProviderJson(ports, `${config.authority}/oauth2/v2.0/token`, signal, "entra_token_exchange_failed", 65536,
          { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
        if (typeof token.id_token !== "string" || !token.id_token) throw new EntraIdentityError(401, "missing_id_token");
        return verify(token.id_token, input.nonce, signal);
      });
    }
  };
}
