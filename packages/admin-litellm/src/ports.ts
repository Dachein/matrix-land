export type UsageLedgerCoverage = {
  available: boolean;
  dataThroughDate?: string;
};

export type UsageLedgerRollup = {
  id: string;
  scopeType: string;
  scopeId: string;
  periodType: "month";
  periodStart: string;
  periodEnd: string;
  requests: number;
  blockedRequests: number;
  failedRequests: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  reasoningOutputTokens: number;
  billableUnits: number;
  estimatedCostUsd: number;
  updatedAt: string;
};

export type UsageLedgerSeries = {
  periodStart: string;
  groupType: string;
  groupId: string;
  requests: number;
  blockedRequests: number;
  failedRequests: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  reasoningOutputTokens: number;
  billableUnits: number;
  estimatedCostUsd: number;
};

export type AdminUsageLedger = {
  available: boolean;
  usage: UsageLedgerRollup[];
  series: UsageLedgerSeries[];
  requestTotal: number;
};

type LedgerRange = {
  fromDate: string;
  toDate: string;
};

type AdminLedgerInput = LedgerRange & {
  groupBy: string;
  scopeType?: string;
  scopeId?: string;
};

/** Only the host owns identity, credentials, storage and transport. */
export type PluginContext = { request: Request };
export type AdminIdentity = { id: string; email: string };
export type ExportTickets = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<unknown>;
  delete(key: string): Promise<unknown>;
};
export type Transport<C extends PluginContext> = {
  adminJson<T = unknown>(context: C, path: string, init?: { method?: string; body?: unknown }): Promise<T>;
};
type CommonPorts<C extends PluginContext> = Transport<C> & {
  httpError(status: number, code: string): Error;
  json(body: unknown, init?: ResponseInit): Response;
  readBody<T>(request: Request): Promise<T>;
  requireAdminPortalUser(context: C): Promise<AdminIdentity>;
};
export type AllocationsPorts<C extends PluginContext> = CommonPorts<C> & {
  baseUrl(context: C): string;
  modelOptions(value: unknown[]): unknown[];
  requireText(value: unknown, code: string, maxLength: number): string;
};
export type UsagePorts<C extends PluginContext> = CommonPorts<C> & {
  clock?: () => Date;
  optionalText(value: unknown, maxLength: number): string;
  readAdminUsageLedger(context: C, input: AdminLedgerInput): Promise<AdminUsageLedger>;
  readUsageLedgerCoverage(context: C): Promise<UsageLedgerCoverage>;
  exportTickets(context: C): ExportTickets | undefined;
  exportPath(context: C): string;
};
