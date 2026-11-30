import { Button, ButtonLink } from "../../../../../src/portal/components/Button";
import { FeedbackNotice } from "../../../../../src/portal/components/FeedbackNotice";
import { FormField, TextInput } from "../../../../../src/portal/components/FormField";
import { ModalShell } from "../../../../../src/portal/components/ModalShell";
import { PageHeading } from "../../../../../src/portal/components/PageHeading";
import { SegmentedControl } from "../../../../../src/portal/components/SegmentedControl";
import { WorkspaceListbox } from "../../../../../src/portal/components/WorkspaceListbox";
import { invalidateMemoryResources, loadMemoryResource } from "../../../../../src/portal/lib/memoryResourceCache";
import type { LiteLlmUiHost } from "../../../../../packages/admin-litellm/src/ui";
import { PortalRouteLoading } from "../../components/PortalRecovery";

export const liteLlmUiHost: LiteLlmUiHost = {
  components: {
    Button, ButtonLink, FeedbackNotice, FormField, TextInput,
    ModalShell, PageHeading, SegmentedControl, WorkspaceListbox,
    Loading: () => <PortalRouteLoading variant="admin" />
  },
  fetcher: (input, init) => fetch(input, init),
  cache: { load: loadMemoryResource, invalidate: invalidateMemoryResources },
  download: url => window.location.assign(url),
  usageHref: "#/admin/gateway/usage"
};
