import {z} from 'zod';

/** Published, opt-in coordinator policy. Workers cannot recursively delegate. */
export const mateDelegationPolicySchema=z.object({
  targets:z.array(z.object({
    mateId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/),
    releaseId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/)
  }).strict()).min(1).max(8),
  maxChildren:z.number().int().min(1).max(3)
}).strict().refine(value=>new Set(value.targets.map(t=>t.mateId)).size===value.targets.length,'duplicate_delegation_target');
export type MateDelegationPolicy=z.infer<typeof mateDelegationPolicySchema>;
export type MateDelegationTarget = {mateId:string;releaseId:string;version:number;displayName:string;jobRole:string};
export type MateDelegationTargetPage = {targets:MateDelegationTarget[];nextCursor:string|null};

/** Editing the selected set never silently upgrades an existing release pin. */
export function selectDelegationTargets(current:MateDelegationPolicy,ids:string[],available:MateDelegationTarget[]) {
 if(ids.length>8||new Set(ids).size!==ids.length)throw new Error('delegation_target_limit');
 return {...current,targets:ids.map(mateId=>{
   const previous=current.targets.find(target=>target.mateId===mateId);
   if(previous)return {...previous};
   const next=available.find(target=>target.mateId===mateId);
   if(!next)throw new Error('delegation_target_unavailable');
   return {mateId,releaseId:next.releaseId};
 })};
}
