import { LiteLlmAdminPage } from "../../../../packages/admin-litellm/src/ui";
import { useI18n } from "../../../../src/portal/i18n";
import type { PortalCatalog } from "../../../../src/shared/types";
import type { AdminGatewaySection } from "../admin/gateway/types";
import { liteLlmUiHost } from "../admin/gateway/uiHost";
import "../../../../packages/admin-litellm/src/ui/styles.css";

export function PortalAdminGateway({ catalog, onSectionChange, section }: {
  catalog: PortalCatalog;
  onSectionChange: (section: AdminGatewaySection) => void;
  section: AdminGatewaySection;
}) {
  const { locale } = useI18n();
  return <LiteLlmAdminPage host={liteLlmUiHost} locale={locale}
    sessionKey={catalog.currentUser.id} role={catalog.currentUser.role}
    section={section} onSectionChange={onSectionChange} />;
}
