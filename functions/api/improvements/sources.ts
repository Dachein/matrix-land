import { HttpError } from '../http.ts';
import { workspaceModulesFromEnv } from '../../../src/shared/workspaceModules.ts';
import type { PagesContext } from '../env.ts';

export type ImprovementSourceRef =
  | { kind: 'forum_topic'; topicId: string }
  | { kind: 'agent_run'; mateId: string; taskId: string; runId: string };
export type SourceContent = { title: string; content: string };
export type SourceResolver = (context: PagesContext, ref: ImprovementSourceRef) => Promise<SourceContent>;

export function sourceReference(input: Record<string, unknown>): ImprovementSourceRef {
  const fields = input.kind === 'forum_topic' ? ['kind', 'topicId'] : input.kind === 'agent_run' ? ['kind', 'mateId', 'taskId', 'runId'] : [];
  if (!fields.length || Object.keys(input).some(key => !fields.includes(key))) throw new HttpError(400, 'invalid_improvement_source');
  for (const key of fields.slice(1)) {
    if (typeof input[key] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/.test(input[key] as string)) throw new HttpError(400, 'invalid_improvement_source');
  }
  return input.kind === 'forum_topic'
    ? { kind: 'forum_topic', topicId: input.topicId as string }
    : { kind: 'agent_run', mateId: input.mateId as string, taskId: input.taskId as string, runId: input.runId as string };
}

export async function sourceSnapshot(value: SourceContent) {
  const encoded = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return {
    title: value.title.slice(0, 160), content: value.content.slice(0, 8000),
    truncated: value.title.length > 160 || value.content.length > 8000,
    sha256: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  };
}

export function requireSourceModule(context: PagesContext, reference: ImprovementSourceRef) {
  const required = reference.kind === 'forum_topic' ? 'discussions' : 'mate';
  if (!workspaceModulesFromEnv(context.env).includes(required)) throw new HttpError(404, 'improvement_source_unavailable');
}
