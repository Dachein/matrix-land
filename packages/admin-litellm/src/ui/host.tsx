import { createContext, useContext, type ComponentType, type ReactNode, type ButtonHTMLAttributes, type AnchorHTMLAttributes, type InputHTMLAttributes } from "react";
import { translator } from "./messages";

// This contract belongs to the plugin. A host supplies its accessible design system;
// the plugin never imports a host application or reads its global context.
type ButtonOptions = {
  iconBefore?: ReactNode; iconAfter?: ReactNode; isLoading?: boolean;
  size?: "default" | "compact"; variant?: "primary" | "secondary" | "danger" | "icon";
};
type ChoiceProps<T extends string> = {
  ariaLabel: string; className?: string; onChange: (value: T) => void;
  options: Array<{ label?: ReactNode; value: T; disabled?: boolean }>; value: T;
};
export type LiteLlmUiComponents = {
  Button: ComponentType<ButtonHTMLAttributes<HTMLButtonElement> & ButtonOptions>;
  ButtonLink: ComponentType<AnchorHTMLAttributes<HTMLAnchorElement> & ButtonOptions>;
  TextInput: ComponentType<InputHTMLAttributes<HTMLInputElement>>;
  FormField: ComponentType<{ children: ReactNode; label: ReactNode; full?: boolean; description?: ReactNode }>;
  FeedbackNotice: ComponentType<{ children: ReactNode; tone?: "info" | "success" | "warning" | "error" | "loading" | "permission" }>;
  PageHeading: ComponentType<{ id: string; title: ReactNode; className?: string; actions?: ReactNode; children?: ReactNode }>;
  SegmentedControl: <T extends string>(props: ChoiceProps<T>) => ReactNode;
  WorkspaceListbox: <T extends string>(props: Omit<ChoiceProps<T>, "options"> & {
    options: Array<{ label: ReactNode; value: T; disabled?: boolean }>; variant?: "select" | "filter";
  }) => ReactNode;
  ModalShell: ComponentType<{
    ariaLabel: string; children: ReactNode; header?: ReactNode; headerActions?: ReactNode;
    headerClassName?: string; modalClassName?: string; overlayClassName?: string; onClose: () => void;
  }>;
  Loading: ComponentType;
};
export type LiteLlmUiHost = {
  components: LiteLlmUiComponents;
  /** Authenticated same-origin transport. Never pass provider management credentials to UI. */
  fetcher: typeof fetch;
  cache: {
    load: <T>(options: { forceRefresh?: boolean; key: string; load: () => Promise<T>; maxAgeMs: number }) => Promise<T>;
    invalidate: (prefix: string) => void;
  };
  download: (url: string) => void;
  usageHref: string;
};
const HostContext = createContext<{ host: LiteLlmUiHost; locale: "en" | "zh-CN" } | undefined>(undefined);
function useHostContext() {
  const value = useContext(HostContext);
  if (!value) throw new Error("litellm_ui_host_required");
  return value;
}
export function LiteLlmUiProvider({ host, locale, children }: { host: LiteLlmUiHost; locale: "en" | "zh-CN"; children: ReactNode }) {
  return <HostContext.Provider value={{ host, locale }}>{children}</HostContext.Provider>;
}
export function useLiteLlmUiHost() { return useHostContext().host; }
export function useI18n() { const { locale } = useHostContext(); return { locale, t: translator(locale) }; }

// Keep the adapter at the rendering boundary so all plugin panels use the same host.
export function Button(props: React.ComponentProps<LiteLlmUiComponents["Button"]>) { const C = useLiteLlmUiHost().components.Button; return <C {...props} />; }
export function ButtonLink(props: React.ComponentProps<LiteLlmUiComponents["ButtonLink"]>) { const C = useLiteLlmUiHost().components.ButtonLink; return <C {...props} />; }
export function TextInput(props: React.ComponentProps<LiteLlmUiComponents["TextInput"]>) { const C = useLiteLlmUiHost().components.TextInput; return <C {...props} />; }
export function FormField(props: React.ComponentProps<LiteLlmUiComponents["FormField"]>) { const C = useLiteLlmUiHost().components.FormField; return <C {...props} />; }
export function FeedbackNotice(props: React.ComponentProps<LiteLlmUiComponents["FeedbackNotice"]>) { const C = useLiteLlmUiHost().components.FeedbackNotice; return <C {...props} />; }
export function PageHeading(props: React.ComponentProps<LiteLlmUiComponents["PageHeading"]>) { const C = useLiteLlmUiHost().components.PageHeading; return <C {...props} />; }
export function ModalShell(props: React.ComponentProps<LiteLlmUiComponents["ModalShell"]>) { const C = useLiteLlmUiHost().components.ModalShell; return <C {...props} />; }
export function SegmentedControl<T extends string>(props: ChoiceProps<T>) { const C = useLiteLlmUiHost().components.SegmentedControl; return <C {...props} />; }
export function WorkspaceListbox<T extends string>(props: Omit<ChoiceProps<T>, "options"> & { options: Array<{label: ReactNode; value: T; disabled?: boolean}>; variant?: "select" | "filter" }) {
  const C = useLiteLlmUiHost().components.WorkspaceListbox; return <C {...props} />;
}
export function PortalRouteLoading(_props: { variant?: "admin" }) { const C = useLiteLlmUiHost().components.Loading; return <C />; }
