# LiteLLM administration plugin

`@matrixland/admin-litellm` owns token inventory and lifecycle operations, user allocations, budget propagation, bounded usage aggregation/export and a typed browser client. API version 1 is mounted at `/api/admin/plugins/litellm/v1`. The existing Portal management page uses this client; its React panels still belong to Portal and are not yet an independently distributed UI package.

The package has no Portal imports, Cloudflare globals, database driver or access to environment credentials. It can be copied out of this repository and developed using Node 22.18+ and TypeScript. Run `npm install`, `npm run typecheck` and `npm test` in this directory. This is a source TypeScript package for bundlers or Node's type stripping; no npm publication is implied.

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

Independent UI distribution, per-capability delegation, install/uninstall lifecycle, independent deployments and the Entra adapter remain separate roadmap work. Tests exercise the browser client against the service, missing/member authorization, provider mutation dispatch, usage/export and loading the source package outside the repository.
