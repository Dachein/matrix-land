import {createLlmGatewayAdminUsageApi as createPluginUsage} from '../../../packages/admin-litellm/src/usage.ts';
export {gatewayRequestsCsv,usageRequestExportParams} from '../../../packages/admin-litellm/src/usage.ts';
import type { PortalCatalog } from "../../../src/shared/types.ts";
import {readAdminUsageLedger,readUsageLedgerCoverage} from "./usageLedger.ts";

type CurrentUser = PortalCatalog["currentUser"];

type LlmGatewayAdminUsageEnv = {
  DB?: D1Database;
  LITELLM_URL?: string;
  PORTAL_KV?: KVNamespace;
};

type LlmGatewayAdminUsageContext<TEnv extends LlmGatewayAdminUsageEnv> = EventContext<TEnv, string, unknown>;

type LlmGatewayAdminUsageDeps<TEnv extends LlmGatewayAdminUsageEnv> = {
  adminJson<T = unknown>(context: LlmGatewayAdminUsageContext<TEnv>, gatewayPath: string, init?: { method?: string; body?: unknown }): Promise<T>;
  clock?: () => Date;
  httpError(status: number, message: string): Error;
  json(body: unknown, init?: ResponseInit): Response;
  optionalText(value: unknown, maxLength: number): string;
  readBody<T>(request: Request): Promise<T>;
  requireAdminPortalUser(context: LlmGatewayAdminUsageContext<TEnv>): Promise<CurrentUser>;
  readAdminUsageLedger?: typeof readAdminUsageLedger;
  readUsageLedgerCoverage?: typeof readUsageLedgerCoverage;
};

export function createLlmGatewayAdminUsageApi<TEnv extends LlmGatewayAdminUsageEnv>(deps:LlmGatewayAdminUsageDeps<TEnv>){
 return createPluginUsage<LlmGatewayAdminUsageContext<TEnv>>({...deps,readAdminUsageLedger:(context,input)=>(deps.readAdminUsageLedger??readAdminUsageLedger)(context.env.DB,input),readUsageLedgerCoverage:context=>(deps.readUsageLedgerCoverage??readUsageLedgerCoverage)(context.env.DB),exportTickets:context=>context.env.PORTAL_KV,exportPath:context=>new URL(context.request.url).pathname.startsWith('/api/admin/plugins/litellm/v1/')?'/api/admin/plugins/litellm/v1/usage/export':'/api/llm-gateway/admin/usage/export'});
}
