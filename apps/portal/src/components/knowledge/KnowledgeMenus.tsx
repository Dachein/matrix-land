import { useLayoutEffect, useMemo, useRef } from "react";
import type { Controller } from "./knowledgePresentation";
import { useI18n } from "../../../../../src/portal/i18n";
import {
  FolderOpen,
  FileText,
  Pencil,
  Trash2,
  Download,
  Share2,
  Users,
  ArrowRightLeft,
  BookOpen,
  Power,
  PanelRight,
  Map
} from "lucide-react";
import { CopyForAgentButton } from "../../../../../src/portal/components/WorkspaceAgentHandoff";
import { useViewportPopover } from "../../../../../src/portal/components/useViewportPopover";
import {
  knowledgeAgentHandoffText,
  canRenameKnowledgeItem,
  canDeleteKnowledgeItem,
  canDirectlyEditKnowledgeItem,
  downloadKnowledgeItem,
  canCreateKnowledgePublicShare,
  canManageKnowledgeAccess,
  canManageKnowledgeService,
  canUpdateKnowledgeServiceInfo
} from "../../../../../src/portal/knowledge/utils";
import { knowledgeDisplayPath, ContextAction } from "./knowledgePresentation";
import { objectRef } from '../../../../../src/shared/dataMap';
import { mapCoordinate } from '../../../../../src/shared/privateMapCursor';
import { portalRoutePath } from '../../routing/portalRoutes';

const menuWidth = 188;

export function PortalKnowledgeContextMenu({ controller }: { controller: Controller }) {
  const { locale, t } = useI18n();
  const menu = controller.contextMenu;
  const menuRef = useRef<HTMLDivElement>(null);
  const anchor = menu?.anchor ?? null;
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
  const anchoredPosition = useViewportPopover(Boolean(anchor), anchorRef, menuRef, { align: "end", width: menuWidth });
  const ready = anchoredPosition.visibility !== "hidden";
  useLayoutEffect(() => {
    if (menu?.keyboard && ready) {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    }
  }, [menu, ready]);

  if (!menu) return null;
  const { item, point, propertiesOnly } = menu;
  const isMyFolder = controller.section === "my";
  const position = point ? pointerMenuPosition(point) : anchoredPosition;

  return (
    <div
      aria-label={t("knowledge.contextMenuAria")}
      className="portal-knowledge-context-menu"
      onClick={(event) => event.stopPropagation()}
      ref={menuRef}
      role="menu"
      style={position}
    >
      {!propertiesOnly && (
        isMyFolder ? (
          <>
            <ContextAction icon={item.kind === "folder" ? <FolderOpen size={15} /> : <FileText size={15} />} label={t("knowledge.open")} onClick={() => controller.openItemFromPrimaryAction(item)} />
            <CopyForAgentButton
              actionLabel={t("knowledge.copyForAgent")}
              handoffText={knowledgeAgentHandoffText(
                item,
                knowledgeDisplayPath(controller.section, controller.breadcrumbs.map((crumb) => crumb.label), item, t),
                locale
              )}
              onCopied={() => controller.setContextMenu(undefined)}
              role="menuitem"
              variant="compact"
            />
            {canRenameKnowledgeItem(item) && <ContextAction icon={<Pencil size={15} />} label={t("knowledge.rename")} onClick={() => controller.openRenameDialog(item)} />}
            {canDeleteKnowledgeItem(item) && <ContextAction icon={<Trash2 size={15} />} label={t("knowledge.delete")} onClick={() => controller.openDeleteDialog(item)} tone="danger" />}
          </>
        ) : (
          <>
            <ContextAction icon={item.kind === "folder" ? <FolderOpen size={15} /> : <FileText size={15} />} label={t("knowledge.open")} onClick={() => controller.openItemFromPrimaryAction(item)} />
            {canDirectlyEditKnowledgeItem(item) && <ContextAction icon={<Pencil size={15} />} label={t("knowledge.editContent")} onClick={() => void controller.openEditDialog(item)} />}
            {item.kind !== "folder" && <ContextAction icon={<Download size={15} />} label={t("knowledge.download")} onClick={() => downloadKnowledgeItem(item)} />}
            {canCreateKnowledgePublicShare(item) && <ContextAction icon={<Share2 size={15} />} label={t("knowledge.publicShareTitle")} onClick={() => controller.shareKnowledgeItem(item)} />}
            {canManageKnowledgeAccess(item) && <ContextAction icon={<Users size={15} />} label={t("knowledge.setCollaborators")} onClick={() => controller.openAccessSettings(item)} />}
            {item.kind === "folder" && !item.parentPath && item.capabilities.canTransferOwnership && <ContextAction icon={<ArrowRightLeft size={15} />} label={t("knowledge.ownerTransfer")} onClick={() => controller.openOwnerTransfer(item)} />}
            {(canManageKnowledgeService(item) || canUpdateKnowledgeServiceInfo(item)) && <ContextAction icon={<BookOpen size={15} />} label={item.agentEnabled ? t("knowledge.updateService") : t("knowledge.enableService")} onClick={() => controller.openKnowledgeServiceSettings(item)} />}
            {canManageKnowledgeService(item) && item.agentEnabled && <ContextAction icon={<Power size={15} />} label={t("knowledge.disableService")} onClick={() => controller.openDisableKnowledgeService(item)} tone="danger" />}
          </>
        )
      )}
      {!propertiesOnly&&mapCoordinate.test(item.id)&&<ContextAction icon={<Map size={15} />} label={t('map.openKnowledgeInMap')}
        onClick={()=>window.location.assign(portalRoutePath({page:'data-map',ref:objectRef({kind:'knowledge_object',id:item.id})}))} />}
      {isMyFolder && <ContextAction icon={<PanelRight size={15} />} label={t(item.kind === "folder" && !item.parentPath ? "knowledge.knowledgeBaseSettings" : "knowledge.more")} onClick={() => controller.openItemProperties(item)} />}
      {!propertiesOnly && !isMyFolder && canDeleteKnowledgeItem(item) && <ContextAction icon={<Trash2 size={15} />} label={t("knowledge.delete")} onClick={() => controller.openDeleteDialog(item)} tone="danger" />}
    </div>
  );
}

function pointerMenuPosition({ x, y }: { x: number; y: number }) {
  const inset = 8;
  const preferredHeight = 220;
  const width = Math.min(menuWidth, document.documentElement.clientWidth - 2 * inset);
  const left = Math.max(inset, Math.min(x, document.documentElement.clientWidth - width - inset));
  const top = Math.max(inset, Math.min(y, window.innerHeight - preferredHeight - inset));
  return { left, top, width, maxHeight: window.innerHeight - top - inset };
}
