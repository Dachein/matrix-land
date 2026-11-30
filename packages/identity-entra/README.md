# MatrixLand Entra identity provider

`@matrixland/identity-entra` 0.1.0 is a server-side TypeScript source package for a
tenant-specific Microsoft Entra ID confidential web client. It builds an OIDC
authorization URL with PKCE, exchanges a code, and verifies the returned ID token
using `jose`. It has no dependency on Portal, D1, Cloudflare bindings, or platform
sessions. It is currently bundled with the Auth Worker, not published to npm.

## Ownership and integration

The host owns authentication configuration and secrets, random state/nonce/PKCE
verifier generation, a signed state cookie, atomic one-time state consumption,
account linking, access policy, roles, audit records, and session issuance. The
adapter never creates a platform user, trusts an email as an account match, or
maps a provider role to a platform role. It does not call Microsoft Graph.

```ts
import { createEntraIdentityProvider, resolveEntraConfig } from "@matrixland/identity-entra";

// Values come from trusted server configuration; never from the login request.
const config = resolveEntraConfig({
  tenantId, clientId, clientSecret, redirectUri,
  scopes: "openid profile email"
});
const provider = createEntraIdentityProvider(config, { fetcher: fetch });
const location = await provider.authorizationUrl({ state, nonce, verifier });

// The host validates and atomically consumes its state BEFORE this call.
const identity = await provider.authenticate({ code, verifier, nonce });
// identity contains only provider, providerSubject, tenantId, and objectId.
// Resolve an explicitly linked, active local account and recheck its access
// policy before issuing a session using the host's own current role data.
```

`providerSubject` preserves the existing MatrixLand format `<tenantId>:<oid>`;
`provider` is `microsoft_entra_id`. The adapter returns a frozen identity and does
not return access tokens, refresh tokens, emails, groups, names, or roles.
`verifyIdToken(idToken, nonce)` exposes the same verification separately; its
caller still owns the state, nonce, and session lifecycle. The exported manifest
declares API version 1 and trusted in-process execution. This is not a dynamic
plugin loader, a sandbox, or a capability grant.

In the current Auth host, `/auth/entra/start` and `/auth/entra/callback` keep their
existing routes. `link=1` requires an existing active platform session both when
starting and when completing authorization, for the same user. Linking cannot
overwrite a different identity or take another user's binding. Concurrent links
in this path use an atomic conditional write. Login rejects ambiguous legacy
bindings instead of choosing an account. This does not add a database-wide
unique constraint or change other directory import writers.

## Host lifecycle management

The Auth host owns the Entra admission policy in `auth_identity_plugin_events`.
Apply `schemas/auth/0003_entra_plugin_lifecycle.sql` before deploying this host
version. The independent provider package does not read this table.

Administrators manage this policy at `/admin/plugins`. Portal proxies the fixed
Auth endpoint `/v1/admin/identity-plugins/entra/lifecycle` with its service
credential and the current user session. Auth requires both, then rechecks the
active user's administrator role and email admission. GET returns current policy,
configuration availability, allowed lifecycle actions, and 20 history entries;
`before` paginates older revisions. POST accepts `enabled`, `baseRevision`,
`pluginVersion`, `reason`, and an actor-scoped `Idempotency-Key`. Event history
cannot be updated or deleted; concurrent stale writes cannot replace new policy.

Disabling requires configured email OTP and a signed email-authenticated session
for the same current allowed address, authenticated within the last 15 minutes.
Existing sessions without `auth_time` remain valid for ordinary access, but the
administrator must sign out and sign in with email OTP to disable Entra. Enabling
requires structurally valid Entra configuration, not proof of tenant connectivity.

Disable commits the policy event and removal of outstanding Entra states together.
Signed authorization states carry the policy revision; the host checks it before
and after provider exchange and before returning the session. A disable/re-enable
cycle invalidates old authorizations. Existing issued sessions, links and secrets
are retained. This is admission control, not session revocation or plugin removal.
The initial policy allows the configured provider; unavailable policy storage
blocks Entra admission. Email session discovery still works independently.

## Configuration and compatibility

- Tenant and client IDs must be GUIDs. Multi-tenant `common`, `organizations`,
  `consumers`, and tenant domain aliases are not supported.
- A client secret is required. Certificate credentials and public clients are
  not implemented. Secrets remain in the host and are sent only to the fixed
  tenant's token endpoint.
- Authority defaults to `https://login.microsoftonline.com/<tenantId>`. Supported
  canonical hosts are `login.microsoftonline.com`, `login.microsoftonline.us`,
  and `login.partner.microsoftonline.cn`. An optional trailing `/v2.0` is accepted.
  Arbitrary authority hosts and legacy aliases are rejected. Existing custom
  installations must check their authority before upgrading.
- Redirect URI is trusted configuration: HTTPS, or HTTP on a loopback host for
  development. Register that exact callback with Entra; request headers cannot
  select a different callback.
- Scopes default to `openid profile email`; `openid` is required. Other explicitly
  host-configured scopes are preserved, not automatically added. This package
  neither provisions consent nor uses Graph access tokens.
- Configuration validity only means the values satisfy these local rules. It
  does not prove the tenant, secret, consent, or callback registration works.

Verification requires RS256, a matching signing key, fixed issuer/audience/tenant,
version 2.0, nonce, object ID, subject, issuance and expiry claims. Future issuance
and not-before checks allow 60 seconds of clock skew; expired tokens are rejected.
Multi-audience tokens require the configured client as authorized party. Embedded
key URLs are rejected. Discovery cannot change the issuer; JWKS stays on the
configured Microsoft origin and supported discovery paths. Key metadata issuer,
when present, must match the configured tenant issuer. Discovery and keys are
fetched for each verification, including after key rotation; no persistent cache
or automatic retry is implemented.

All provider requests refuse redirects. Code exchange, discovery, and JWKS share
one deadline (15 seconds by default, at most 30), including response body reads.
Token/discovery responses are limited to 64 KiB and JWKS to 256 KiB. Injected
transport may set `timeoutMs` and `now` for tests. Errors are
`EntraIdentityError` with a status and a fixed message code; provider descriptions,
tokens, and secrets are never copied into error messages. The host presents its
own localized login feedback.

## Independent development and verification

From the repository:

```sh
npm --prefix packages/identity-entra run typecheck
npm --prefix packages/identity-entra test
node --test --experimental-strip-types workers/auth/src/login/entra.test.mjs
```

To develop outside this repository, copy this package directory, run `npm install`,
then `npm run typecheck` and `npm test`. The runtime dependency is `jose`; esbuild
and TypeScript are development dependencies. A TypeScript-capable bundler consumes
the source export. Node tests require Node 22.18 or newer.

Tests use generated RSA keys and synthetic provider responses, including signed
invalid claims, key rotation, tampering, authority boundaries, timeouts and response
limits. An isolation test copies the source outside the repository and bundles it
using only the declared runtime dependency. Host integration tests exercise the
actual Auth handler and SQLite, one-time OAuth state, explicit binding, local
roles, email restrictions, duplicate bindings, and concurrent linking attempts.
These are not real-tenant acceptance tests. Installation/provisioning UI, real
Entra login, and Graph directory integration remain separate work.

Protocol references: [Microsoft ID tokens](https://learn.microsoft.com/en-us/entra/identity-platform/id-tokens),
[claims validation](https://learn.microsoft.com/en-us/entra/identity-platform/claims-validation),
[national clouds](https://learn.microsoft.com/en-us/entra/identity-platform/authentication-national-cloud),
and [jose](https://github.com/panva/jose).
