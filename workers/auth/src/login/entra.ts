import {requireEntraAdmission} from './entraAdmission.ts';
import { createEntraIdentityProvider, EntraIdentityError } from "../../../../packages/identity-entra/src/index.ts";
import { requireEntraAuthConfig } from "../configuration.ts";
import { randomBase64Url, sha256 } from "../crypto.ts";
import { requireLoginEmailAllowed } from "../emailOtp.ts";
import { readUniqueAuthUserByProvider } from "../repositories/users/reads.ts";
import { requireAuthoritativeSessionUser } from "../identity/users.ts";
import { cookieHeader, cookieValue, redirect } from "../session/cookies.ts";
import { normalizeLoginReturnTo, normalizeRedirectPath } from "../session/navigation.ts";
import { signAuthToken, verifyAuthToken } from "../token.ts";
import { type Env, HttpError } from "../types.ts";
import { finishConfirmedLogin, redirectToLoginError } from "./session.ts";
import type { OAuthStatePayload } from "./types.ts";

// The host owns OAuth state, explicit account linking, allowlists and platform sessions.
export async function startEntraLogin(request: Request, env: Env) {
  const config = requireEntraAuthConfig(env);
  const admission = await requireEntraAdmission(env);
  const requestUrl = new URL(request.url);
  const redirectPath = normalizeRedirectPath(requestUrl.searchParams.get("redirect") ?? env.POST_LOGIN_REDIRECT_PATH ?? "/home");
  const returnTo = normalizeLoginReturnTo(request, env, requestUrl.searchParams.get("return_to"));
  const state = randomBase64Url(32);
  const nonce = randomBase64Url(32);
  const verifier = randomBase64Url(64);
  const linkingUser = requestUrl.searchParams.get("link") === "1" ? await requireAuthoritativeSessionUser(request, env) : undefined;
  const stateToken = await signAuthToken(env, {
    linkUserId: linkingUser?.id,
    typ: "oauth_state",
    providerRevision: admission.revision,
    state,
    nonce,
    verifier,
    redirectPath,
    returnTo,
    exp: Math.floor(Date.now() / 1000) + 600
  });
  await env.AUTH_DB.prepare("INSERT INTO auth_oauth_states (state_hash, expires_at) VALUES (?, ?)")
    .bind(await sha256(state), Math.floor(Date.now() / 1000) + 600).run();
  const authorizeUrl = await createEntraIdentityProvider(config).authorizationUrl({
    state, nonce, verifier, selectAccount: Boolean(linkingUser)
  });

  return redirect(authorizeUrl, {
    headers: {
      "Set-Cookie": cookieHeader("workspace_oauth_state", stateToken, request, {
        maxAge: 600,
        sameSite: "Lax"
      })
    }
  });
}

export async function completeEntraLogin(request: Request, env: Env, requestId: string) {
  const config = requireEntraAuthConfig(env);
  const url = new URL(request.url);
  const error = url.searchParams.get("error");

  if (error) {
    return redirectToLoginError(request, "entra_authorization_denied");
  }

  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");
  const stateCookie = cookieValue(request, "workspace_oauth_state");

  if (!code || !returnedState || !stateCookie) {
    return redirectToLoginError(request, "missing_oauth_state");
  }

  let statePayload: OAuthStatePayload;

  try {
    statePayload = await verifyAuthToken(env, stateCookie) as OAuthStatePayload;
  } catch {
    return redirectToLoginError(request, "invalid_oauth_state");
  }

  if (statePayload.typ !== "oauth_state" || statePayload.state !== returnedState || !statePayload.verifier || !statePayload.nonce) {
    return redirectToLoginError(request, "invalid_oauth_state");
  }

  const consumedState = await env.AUTH_DB.prepare("DELETE FROM auth_oauth_states WHERE state_hash = ? AND expires_at >= ? RETURNING state_hash")
    .bind(await sha256(statePayload.state), Math.floor(Date.now() / 1000)).first();
  if (!consumedState) return redirectToLoginError(request, "oauth_state_expired_or_consumed");

  try {
    const providerRevision = statePayload.providerRevision ?? 0;
    if (!Number.isSafeInteger(providerRevision) || providerRevision < 0) throw new HttpError(401, "invalid_oauth_state");
    await requireEntraAdmission(env, providerRevision);
    const { provider, providerSubject: subject, tenantId, objectId } = await createEntraIdentityProvider(config).authenticate({
      code, verifier: statePayload.verifier, nonce: statePayload.nonce
    });
    await requireEntraAdmission(env, providerRevision);
    let sessionUser = await readUniqueAuthUserByProvider(env, provider, subject);
    if (statePayload.linkUserId) {
      const verifiedUser = await requireAuthoritativeSessionUser(request, env);
      if (verifiedUser.id !== statePayload.linkUserId) throw new HttpError(403, "identity_link_session_changed");
      await requireLoginEmailAllowed(env, verifiedUser.email);
      if (sessionUser && sessionUser.id !== verifiedUser.id) throw new HttpError(409, "identity_already_linked");
      // Do not overwrite a different established provider identity.
      const result = await env.AUTH_DB.prepare(`UPDATE auth_users SET provider = ?, provider_subject = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'active' AND (provider_subject IS NULL OR provider_subject = '' OR (provider = ? AND provider_subject = ?))
        AND NOT EXISTS (SELECT 1 FROM auth_users other WHERE other.provider = ? AND other.provider_subject = ? AND other.id <> ?)
        AND COALESCE((SELECT enabled FROM auth_identity_plugin_events ORDER BY revision DESC LIMIT 1),1)=1
        AND COALESCE((SELECT MAX(revision) FROM auth_identity_plugin_events),0)=?`)
        .bind(provider, subject, verifiedUser.id, provider, subject, provider, subject, verifiedUser.id, providerRevision).run();
      if (!result.meta.changes) throw new HttpError(409, "identity_link_conflict");
      sessionUser = await readUniqueAuthUserByProvider(env, provider, subject);
    }
    if (!sessionUser) throw new HttpError(428, "identity_link_required");
    if (sessionUser.status !== "active") throw new HttpError(403, "auth_user_inactive");
    await requireLoginEmailAllowed(env, sessionUser.email);
    await requireEntraAdmission(env, providerRevision);
    const response = await finishConfirmedLogin(request, env, {
      identity: { provider, tenantId, objectId, principalName: sessionUser.email ?? "", avatarUrl: "" },
      redirectPath: statePayload.redirectPath, returnTo: statePayload.returnTo,
      requestId, runtimeUser: sessionUser, sessionUser
    });
    await requireEntraAdmission(env, providerRevision);
    return response;
  } catch (error) {
    return redirectToLoginError(request, (error instanceof HttpError || error instanceof EntraIdentityError) ? error.message : "entra_login_failed");
  }
}
