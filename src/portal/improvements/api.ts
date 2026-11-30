export type ImprovementInput = { title: string; description: string; subjectType: 'workspace' | 'app' | 'knowledge' | 'agent'; subjectId: string };
export type ImprovementSignal = ImprovementInput & { id: string; status: 'received' | 'proposed'; createdAt: string; mergedInto: string | null; intakeKind: 'portal' | 'mcp' | 'runtime'; intakeContext: string };
export type ImprovementTask = { id: string; objective: string; acceptanceCriteria: string; status: 'draft'; createdAt?: string };
export type ImprovementDetail = { signal: ImprovementSignal; task: ImprovementTask | null; sources: ImprovementSource[]; mergedReports: {id:string;title:string;reason:string;mergedAt:string;originalTargetId:string}[]; merge: {targetId:string;originalTargetId:string;reason:string;createdAt:string} | null; events: { id: string; kind: 'signal.received' | 'task.proposed' | 'source.attached'; createdAt: string }[] };
export class ImprovementError extends Error {
  readonly status: number;
  constructor(status: number) {
    super('improvement_request_failed');
    this.status = status;
  }
}
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/improvements${path}`, { credentials: 'same-origin', ...init });
  if (!response.ok) throw new ImprovementError(response.status);
  return response.json() as Promise<T>;
}
export const improvementsClient = {
  list: (before?: string, signal?: AbortSignal) => request<{ signals: ImprovementSignal[]; nextCursor: string | null }>(before ? `?before=${encodeURIComponent(before)}` : '', { signal }),
  detail: (id: string, signal?: AbortSignal) => request<ImprovementDetail>(`/${encodeURIComponent(id)}`, { signal }),
  create: (input: ImprovementInput, key: string) => request<{ signal: ImprovementSignal; replayed: boolean }>('', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(input) }),
  merge: (id: string, input: {targetId:string;reason:string}) => request<{merge:{targetId:string};replayed:boolean}>(`/${encodeURIComponent(id)}/merge`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}),
  propose: (id: string, input: { objective: string; acceptanceCriteria: string }) => request<{ task: ImprovementTask; replayed: boolean }>(`/${encodeURIComponent(id)}/proposal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
};

export type ImprovementSourceReference =
  | { kind: 'forum_topic'; topicId: string }
  | { kind: 'agent_run'; mateId: string; taskId: string; runId: string };
export type ImprovementSource = { id: string; kind: ImprovementSourceReference['kind']; reference: ImprovementSourceReference; createdAt: string };
export type ImprovementSourceSnapshot = { reference: ImprovementSourceReference; snapshot: { title: string; content: string; truncated: boolean; sha256: string }; capturedAt: string; changed: boolean; live?: boolean };
export const improvementSourcesClient = {
  attach: (id: string, reference: ImprovementSourceReference) => request<{ source: ImprovementSource; replayed: boolean }>(`/${encodeURIComponent(id)}/sources`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reference) }),
  read: (id: string, sourceId: string, signal?: AbortSignal) => request<ImprovementSourceSnapshot>(`/${encodeURIComponent(id)}/sources/${encodeURIComponent(sourceId)}`, { signal })
};

export function topicIdFromInput(value: string, origin: string): string {
  const trimmed = value.trim();
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed, origin);
    if (url.origin !== origin) return '';
    const match = /^\/discussions\/([A-Za-z0-9][A-Za-z0-9_-]{0,179})\/?$/.exec(url.pathname);
    return match?.[1] ?? '';
  } catch { return ''; }
}

export type AutomaticIntakeView = {
  policy: {revision:number;enabled:boolean;locale:'en'|'zh-CN';enabledSince:string|null};
  runtimeAvailable?:boolean;
  forumAvailable?:boolean;
};
export type AutomaticIntakeInput = {enabled:boolean;locale:'en'|'zh-CN';baseRevision:number;confirmed:true};
const intakeClient = (path:string) => ({
  read:(signal?:AbortSignal)=>request<AutomaticIntakeView>(path,{signal}),
  update:(input:AutomaticIntakeInput,key:string,signal?:AbortSignal)=>request<AutomaticIntakeView>(path,{
    method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(input),signal
  })
});
export const automaticIntakeClient = intakeClient('/automatic-intake');
export const forumIntakeClient = intakeClient('/automatic-intake/forum');
export function isAutomaticFailure(signal:Pick<ImprovementSignal,'intakeKind'|'intakeContext'>) {
  if(signal.intakeKind!=='runtime')return false;
  try{return JSON.parse(signal.intakeContext)?.eventKind==='runtime.run.failed';}catch{return false;}
}
export function isAutomaticForumFeedback(signal:Pick<ImprovementSignal,'intakeContext'>) {
  try{return JSON.parse(signal.intakeContext)?.eventKind==='forum.feedback.created';}catch{return false;}
}
