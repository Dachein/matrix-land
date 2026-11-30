import {z} from 'zod';
const coordinate=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{2,179}$/);
export const runtimeFailureReferenceSchema=z.object({kind:z.literal('agent_run'),mateId:coordinate,taskId:coordinate,runId:coordinate}).strict();
export const failedRunMetadataSchema=z.object({id:coordinate,taskId:coordinate,attempt:z.number().int().min(1),status:z.literal('failed'),releaseId:coordinate,startedAt:z.iso.datetime({offset:true}),completedAt:z.iso.datetime({offset:true})});
