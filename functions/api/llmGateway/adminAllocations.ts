import {createLlmGatewayAdminAllocationsApi as createPluginAllocations} from '../../../packages/admin-litellm/src/allocations.ts';
import type { PortalCatalog } from "../../../src/shared/types.ts";
import { normalizeLiteLlmModelOptions } from "./litellm.ts";

type CurrentUser = PortalCatalog["currentUser"];

type LlmGatewayAdminAllocationsEnv = {
  DB?: D1Database;
  LITELLM_URL?: string;
};

type LlmGatewayAdminAllocationsContext<TEnv extends LlmGatewayAdminAllocationsEnv> = EventContext<TEnv, string, unknown>;

type LlmGatewayAdminAllocationsDeps<TEnv extends LlmGatewayAdminAllocationsEnv> = {
  adminJson<T = unknown>(context: LlmGatewayAdminAllocationsContext<TEnv>, gatewayPath: string, init?: { method?: string; body?: unknown }): Promise<T>;
  baseUrl(env: TEnv): string;
  httpError(status: number, message: string): Error;
  json(body: unknown, init?: ResponseInit): Response;
  readBody<T>(request: Request): Promise<T>;
  requireAdminPortalUser(context: LlmGatewayAdminAllocationsContext<TEnv>): Promise<CurrentUser>;
  requireText(value: unknown, errorCode: string, maxLength: number): string;
};

export function createLlmGatewayAdminAllocationsApi<TEnv extends LlmGatewayAdminAllocationsEnv>(deps:LlmGatewayAdminAllocationsDeps<TEnv>){
 return createPluginAllocations<LlmGatewayAdminAllocationsContext<TEnv>>({...deps,baseUrl:context=>deps.baseUrl(context.env),modelOptions:normalizeLiteLlmModelOptions});
}
