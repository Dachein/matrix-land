# Workspace Auth SDK

Worker and Pages helpers for Workspace sessions, resource tokens, App-local MCP authorization and organization directories. Import the standard client from `@frontier-workspace/auth`; dataset helpers are also exported from `@frontier-workspace/auth/datasets`.

## Read-only business datasets (0.2.0)

An App may declare `datasets` in its published `workspace.app-mcp/v1` manifest. This is optional; manifests without datasets retain their existing representation and behavior. Each dataset binds one list and one get tool, both registered GET/read-only/low-risk tools with explicit scopes and no write confirmation.

```ts
const dataset = {
  key: 'customers', label: 'Customers', keyField: 'customer_id',
  fields: [
    {key: 'customer_id', label: 'ID', type: 'string', required: true},
    {key: 'name', label: 'Name', type: 'string', required: true}
  ],
  listTool: 'list_customers', getTool: 'get_customer'
};
```

List tool input is an object with `additionalProperties: false` and properties `after: {type: 'string', maxLength: 1000}` and `limit: {type: 'integer', minimum: 1, maximum: 50}`. Get input has only `id: {type: 'string', maxLength: 256}`, with `required: ['id']`. The tools' paths and allowed roles remain App-defined. Include the dataset in `manifest.datasets` before creating `WorkspaceMcpAuthorization`.

```ts
import {WorkspaceDatasetService} from '@frontier-workspace/auth/datasets';

const datasets = new WorkspaceDatasetService({
  authorization, // WorkspaceMcpAuthorization, with the published manifest
  cursorSecret: env.DATASET_CURSOR_SECRET, // private, stable, at least 32 characters
  readers: {
    customers: {
      async list(context, {after, limit}) {
        // Use parameterized queries and enforce the App's current tenant policy.
        // Return at most limit rows; nextCursor is a private storage position.
        return customerRepository.list(context.principal.sub, {after, limit});
      },
      async get(context, id) {
        return customerRepository.get(context.principal.sub, id);
      },
      async canRead(context, row) {
        // Required on every returned row, including single-record reads.
        return row.owner_id === context.principal.sub;
      }
    }
  }
});

// Route the two registered GET dataset paths here. Map WorkspaceAuthSdkError
// to its status and stable code; do not expose arbitrary internal exceptions.
return datasets.handle(request);
```

The App supplies storage queries and current row policies; this SDK neither grants database permissions nor executes SQL. Auth introspection and current App roles are checked on every call. The declared resource token header is authoritative (`authorization` by default or opt-in `x-workspace-resource-token`). Do not use App owner status alone as a record authorization policy. If field access differs by role, expose distinct appropriately restricted dataset tools; a dataset's declared fields are visible to callers authorized for those tools.

Requests must include `If-Match: "<manifest-sha256>"`, using the SHA-256 of `JSON.stringify(parseWorkspaceAppMcpManifest(manifest))`. The published manifest, its deployment and runtime configuration must agree. Version mismatch returns 412. Source cursors are encrypted and bound to the verified user, dataset and manifest digest; they expire after 15 minutes. A list may have zero readable records and still return a next cursor. Consumers must continue pagination rather than infer hidden record counts. Avoid storing or logging resource tokens and source rows.

The SDK emits only declared fields, rejects invalid required fields and duplicate identifiers, and returns `private, no-store`. Optional absent values must be omitted rather than set to null. Fields support string, number, boolean, date (`YYYY-MM-DD`), enum and string arrays. A primary key is a required nonblank string of at most 256 characters. Each projected record is limited to 64 KiB and the complete response to 1 MiB. Raw repository cursors must be nonempty strings of at most 256 characters. Response schemas are `workspace.dataset-page/v1` (`records`, `nextCursor`) and `workspace.dataset-record/v1` (`record`), both with `dataset` and `manifestSha256`.

Ontology pins the published source version in each model revision, validates field compatibility before publication, and rechecks the live source on every read. It projects only mapped fields. Relationships and action contracts do not acquire executable behavior through a data binding. Changing the source deployment requires reviewing and publishing a new model binding; historical definitions remain immutable.
