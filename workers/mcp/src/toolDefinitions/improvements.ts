import type { McpToolDefinition } from './shared.ts';
import { z } from 'zod';
import { deliveryInputSchema } from '../../../../src/shared/improvementDelivery.ts';
import { verificationCandidateSchema } from '../../../../src/shared/improvementVerification.ts';
const id = {type:'string',pattern:'^[a-f0-9-]{36}$'};
export const improvementToolDefinitions: McpToolDefinition[] = [
  {
    name:'improvement_release_origin',
    description:'Resolve a recurrence report ID to the exact historical release observation and its source report ID after verifying current source access. Returns a null origin for an ordinary report.',
    inputSchema:{type:'object',required:['id'],properties:{id}}
  },
  {
    name:'improvement_release_observations',
    description:'List release observations for a private improvement report. The newest observation on the page has a current release status and a follow-up window. Remaining entries record historical release metadata. Outcomes are observations supplied by the user.',
    inputSchema:{type:'object',required:['id'],properties:{id,before:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER}}}
  },
  {
    name:'improvement_release_follow_ups',
    description:'Check a selected release observation and read feedback received during its window. Supply the improvement report id and observationId from release_observations. Review feedback before drawing a conclusion about recurrence.',
    inputSchema:{type:'object',required:['id','observationId'],properties:{id,observationId:id}}
  },
  {name:'improvement_verifications',description:'Read the current confirmed cases and paginated candidate and reservation metadata for a private task. Candidate source is omitted.',inputSchema:{type:'object',required:['id'],properties:{id,before:id,candidateBefore:id,suiteBefore:{type:'integer',minimum:1,maximum:1001}}}},
  {name:'improvement_verification_result',description:'Read the platform result for a reservation previously confirmed by the user. Use its candidate SHA-256 and request ID when including evidence in a delivery report.',inputSchema:{type:'object',required:['id','requestId'],properties:{id,requestId:id}}},
  {name:'improvement_submit_candidate',description:'Save a bundled JavaScript Worker candidate on a private draft task. Reuse the idempotency key on retry. The user can inspect it in Improvements and separately confirm execution.',inputSchema:{type:'object',required:['id','idempotencyKey','candidate'],properties:{
    id,idempotencyKey:{type:'string',minLength:8,maxLength:128,pattern:'^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$'},
    candidate:{...z.toJSONSchema(verificationCandidateSchema),description:'Up to 16 JavaScript modules, with an existing entrypoint and a combined source limit of 192 KiB.'}
  }}},
  {name:'improvement_executions',description:'List linked execution attempts for a private improvement. For an admitted attempt use mateId and runtimeTaskId with mate_call collaboration. The list does not query current Runtime status.',inputSchema:{type:'object',required:['id'],properties:{id,before:{type:'integer',minimum:1,maximum:1001}}}},
  {name:'improvement_deliveries',description:'Read private delivery reports and human review history. Reported checks are claims, not independently verified tests. Run metadata is rechecked with current access.',inputSchema:{type:'object',required:['id'],properties:{id,before:{type:'integer',minimum:1},delivery:id}}},
  {name:'improvement_deliver',description:'Submit a delivery report against a draft objective and acceptance criteria. Include evidence, failures and unrun checks honestly. Does not execute, approve or publish changes. Human review is required; reuse the idempotency key on retry.',inputSchema:{...z.toJSONSchema(deliveryInputSchema),required:['id','idempotencyKey','baseRevision','report'],properties:{...z.toJSONSchema(deliveryInputSchema).properties,id,idempotencyKey:{type:'string',minLength:8,maxLength:128}}}},
  {name:'improvement_list',description:'List the invoking user’s private improvement reports.',inputSchema:{type:'object',properties:{before:id}}},
  {name:'improvement_get',description:'Read a private report, task draft, source references and merge provenance. Source content is not included.',inputSchema:{type:'object',required:['id'],properties:{id}}},
  {name:'improvement_submit',description:'Record a concrete improvement identified during authorized work. Include reproduction evidence and desired behavior, not credentials or whole conversations. Reuse the idempotency key for retries. This creates feedback only, never executes or releases a change.',inputSchema:{type:'object',required:['title','description','idempotencyKey'],properties:{
    title:{type:'string',minLength:1,maxLength:160},description:{type:'string',minLength:1,maxLength:8000},
    idempotencyKey:{type:'string',minLength:8,maxLength:128,pattern:'^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$'},
    subjectType:{type:'string',enum:['workspace','app','knowledge','agent']},subjectId:{type:'string',minLength:1,maxLength:160}
  }}},
  {name:'improvement_propose',description:'Create a draft objective and acceptance criteria for the invoking user’s report. Does not start an Agent or publish changes.',inputSchema:{type:'object',required:['id','objective','acceptanceCriteria'],properties:{id,objective:{type:'string',minLength:1,maxLength:4000},acceptanceCriteria:{type:'string',minLength:1,maxLength:4000}}}},
  {name:'improvement_merge',description:'Consolidate a confirmed duplicate into another private report owned by the invoking user. Retains all reports, task drafts and source evidence. Both reports must be canonical; groups are limited to 100 reports.',inputSchema:{type:'object',required:['id','targetId','reason'],properties:{id,targetId:id,reason:{type:'string',minLength:1,maxLength:1000}}}}
];
