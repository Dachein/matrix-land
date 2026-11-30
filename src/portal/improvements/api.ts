export type ImprovementInput = { title: string; description: string; subjectType: 'workspace' | 'app' | 'knowledge' | 'agent'; subjectId: string };
export type ImprovementSignal = ImprovementInput & { id: string; status: 'received' | 'proposed'; createdAt: string };
export type ImprovementTask = { id: string; objective: string; acceptanceCriteria: string; status: 'draft'; createdAt?: string };
export type ImprovementDetail = { signal: ImprovementSignal; task: ImprovementTask | null; events: { kind: 'signal.received' | 'task.proposed'; createdAt: string }[] };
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
  propose: (id: string, input: { objective: string; acceptanceCriteria: string }) => request<{ task: ImprovementTask; replayed: boolean }>(`/${encodeURIComponent(id)}/proposal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
};
