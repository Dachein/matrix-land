# LiteLLM administration plugin

`@matrixland/admin-litellm` owns token inventory and lifecycle operations, user allocations, budget propagation, bounded usage aggregation/export and a typed browser client. API version 1 is mounted at `/api/admin/plugins/litellm/v1`. Version 0.2.0 also owns the React page, panels, dialogs, state controller, English/Chinese copy and scoped layout stylesheet. Portal mounts the package through a small host adapter.

The package has no Portal imports, Cloudflare globals, database driver or access to environment credentials. It can be copied out of this repository and developed using Node 22.18+ and TypeScript. Run `npm install`, `npm run typecheck` and `npm test` in this directory. This is a source TypeScript package: the service/client run with Node's type stripping; the React UI requires a TSX-capable bundler and the declared React/Lucide peers. No npm publication is implied.

## Host integration

Call `createLiteLlmAdminPlugin({allocations, usage})` with the ports defined in `src/ports.ts`. Both port sets must use the same authoritative administrator resolver. Pass a context with a `Request`, then call `plugin.handle(context, relativePath)`. The host chooses any additional context fields; the package cannot assume access to them. An undefined response means the method/path is unsupported.

The host supplies:

- Current administrator identity and HTTP/body validation helpers.
- A LiteLLM management transport with server-side credentials, timeout and error handling. Credentials never go to the browser client.
- Model visibility/capability policy and public gateway URL.
- Typed historical usage readers; the current host reads its D1 cost ledger. The plugin does not run SQL or write platform identity/cost tables.
- A plugin-specific export-ticket storage capability and the download route. Tickets retain the existing ten-minute expiry; storage must honor TTL. The current KV adapter is not an atomic consume primitive, so simultaneous redemptions are not guaranteed exactly once.

The MatrixLand host registers only this reviewed package, requires an administrator session, and gates operation on the `models` module plus LiteLLM configuration. Authenticated discovery at `/api/admin/plugins` reports `disabled`, `configuration_required` or `available` without exposing credentials. Availability describes configuration, not a successful live provider connection. Every versioned operation, including export downloads, requires current administrator authorization. Cross-origin browser writes are rejected.

The legacy `/api/llm-gateway/admin/*` endpoints remain compatible through the same extracted implementation; existing ticket URLs retain their original bearer-ticket semantics. New clients receive versioned export URLs. This release does not change login provisioning or member-facing model access.

## Boundaries

This is a trusted, statically registered in-process plugin. Its manifest documents capabilities; it is not a sandbox, independent permission grant, remote code loader, marketplace, or hot-install mechanism. Administrators retain the existing management role. Installing source code does not activate models, create keys or grant a connection new access.

Per-capability delegation, install/uninstall lifecycle, independent deployments and the Entra adapter remain separate roadmap work. The source UI can be developed independently but is currently bundled and deployed with the host. Tests exercise the browser client against the service, missing/member authorization, provider mutation dispatch, usage/export and loading the source package outside the repository.

## UI integration

Import `LiteLlmAdminPage` and `LiteLlmUiHost` from `@matrixland/admin-litellm/ui`, and import `@matrixland/admin-litellm/ui.css` once in the host bundle. Supply:

- `locale`: `en` or `zh-CN`. Plugin copy is packaged and does not depend on a Portal i18n provider. Shared phrases are intentionally self-contained for other hosts.
- `role` and `sessionKey` from the host's authenticated session. Include organization and identity in the key for multi-tenant hosts. Changing the key remounts all UI state; non-admin roles never mount the controller. This is a display boundary; the API must authorize every request.
- `section` (`tokens`, `allocations`, `usage`) and `onSectionChange`. The host owns URL routing. `host.usageHref` supplies the link to the usage route.
- `host.components`: accessible buttons, fields, listbox, modal, page heading, section selector, feedback and loading components, typed by `LiteLlmUiComponents`. Keep component identities stable. The modal must manage focus and Escape. The listbox must support keyboard navigation. The MatrixLand adapter uses the existing shared design system, including orange underline focus feedback.
- `host.fetcher`: authenticated same-origin transport for the versioned plugin API. The service owns provider credentials. The UI never receives management secrets.
- `host.cache`: session-scoped memory reads and prefix invalidation. Cache keys include the supplied session boundary; clear the cache on logout and tenant changes. Force-refresh must bypass cached values. Mutations and failed reads invalidate the boundary; a failed refresh clears displayed inventory and open editors, so navigation cannot restore stale cached data.
- `host.download`: navigation to an authorized export URL returned by the service.

The layout CSS is scoped to `[data-litellm-admin]` and uses the MatrixLand `--portal-*` / `--fw-*` theme tokens. A different host supplies equivalent tokens and primitive styles, or its own theme. The package does not import Portal CSS, route types, identity contexts, global caches, or database drivers. The MatrixLand adapter lives in `apps/portal/src/admin/gateway/uiHost.tsx`; `PortalAdminGateway.tsx` only passes session, locale and route state.

`test/ui.test.mjs` copies the source to a temporary directory outside the repository, bundles it with only declared peer dependencies, rejects application-file dependencies and renders it with a separate host. It covers role denial, loading, both locales, token editing, usage/allocations and translation placeholders. Browser acceptance additionally exercises real UI events against the actual plugin service with a synthetic provider; it does not certify a live LiteLLM installation.


## Host lifecycle admission

MatrixLand now persists administration enable/disable decisions in the host's core
`admin_plugin_events` history. The plugin package still has no database dependency.
Every versioned management request and legacy `llm-gateway/admin/*` request checks
that policy before dispatch, including ticket downloads. No policy cache is used.
This gates token/limit/usage/export administration; it does not stop model calls,
revoke end-user tokens, disable self-service operations or cancel requests already
sent. Existing provider configuration and history remain intact.

The administrator page `/admin/plugins` exposes the policy, dependency state and
change history. `/api/admin/plugins/litellm/lifecycle` supports GET (20 events per
page, `before` revision cursor) and POST (`enabled`, `baseRevision`, `pluginVersion`,
`reason`, plus an `Idempotency-Key`). The host obtains the actor from its verified
admin session. A single append atomically records state and audit evidence;
concurrent changes against a stale revision return 409. Retries with the same key
and payload do not append again. Changing the payload with that key returns 409.
The database rejects updates/deletes of history. No event means initial policy
allows management only when installation module/configuration requirements pass.
Missing lifecycle storage fails closed; apply core migration 0010 before serving
this host release. Re-enabling requires the models module and provisioning config.

This is admission control for a bundled, reviewed plugin. It does not install or
uninstall software, download arbitrary code, delete credentials, or provision an
upstream service. Independent deployments and other hosts must implement their own
admission, authentication, persistence and audit policy before calling the package.
