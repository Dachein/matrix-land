import {failedRunMetadataSchema} from '../../../src/shared/runtimeFailure.ts';
export {runtimeFailureReferenceSchema} from '../../../src/shared/runtimeFailure.ts';
import {HttpError} from '../http.ts';
import type {ImprovementSourceRef,SourceContent} from './sources.ts';
/** A stable metadata projection: never copy model text, prompts, error strings or artifacts. */
export function failedRunSource(reference:Extract<ImprovementSourceRef,{kind:'agent_run'}>,input:unknown):SourceContent{
 const parsed=failedRunMetadataSchema.safeParse(input);
 if(!parsed.success||parsed.data.id!==reference.runId||parsed.data.taskId!==reference.taskId)throw new HttpError(502,'improvement_failure_source_invalid');
 return {title:reference.runId,content:JSON.stringify({mateId:reference.mateId,...parsed.data},null,2)};
}
