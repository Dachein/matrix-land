/** Versioned, installation-local references. Coordinates never confer access. */
export const improvementEvidenceKinds = ['improvement_delivery','improvement_acceptance','improvement_verification'] as const;
export type ImprovementEvidenceKind = typeof improvementEvidenceKinds[number];
export function isImprovementEvidenceKind(kind: string): kind is ImprovementEvidenceKind {
  return improvementEvidenceKinds.some(value => value === kind);
}
export const objectKinds = ['app','agent','app_version','agent_version','feedback','task','run','ontology_model','ontology_version','release_observation','knowledge_object',...improvementEvidenceKinds] as const;
export type ObjectKind = typeof objectKinds[number];
export type ObjectRef = { kind: ObjectKind; id: string; parentId?: string; agentId?: string };
export type MapObject = { ref: string; kind: ObjectKind; title: string; status: string; source: 'core'|'apps'|'runtime'|'knowledge'; observedAt: string };
export type MapEdge = { from: string; to: string; kind: 'proposes'|'version_of'|'reports_on'|'merged_into'|'executed_by'|'uses_version'|'sourced_from'|'current_version'|'references_model'|'has_observation'|'observes_release'|'contains'|'has_delivery'|'has_acceptance'|'accepts_delivery'|'uses_acceptance'|'checks_candidate'|'has_verification'|'recurs_after'|'uses_run' };
export type MapDetail = {
  schemaVersion: 1; object: MapObject; neighbors: MapObject[]; edges: MapEdge[]; incomplete: boolean;
  improvementEvidence?: { signalId: string; deliveryId: string }
    | { signalId: string; suiteId: string; suiteRevision: number; candidateSha256: string };
};
export type MapPage = { schemaVersion: 1; objects: MapObject[]; nextCursor: string|null };
const coordinate = /^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/;
export function objectRef(value: ObjectRef): string {
  const parts = [value.kind, ...(value.kind === 'run' ? [value.agentId,value.parentId] : value.kind.endsWith('_version') ? [value.parentId] : []), value.id];
  if (!objectKinds.includes(value.kind) || parts.some(part=>typeof part !== 'string'||!coordinate.test(part))) throw new Error('invalid_object_reference');
  if(value.kind==='ontology_model'||value.kind==='ontology_version'){
    const key=value.kind==='ontology_model'?value.id:value.parentId;
    if(!key||!/^[a-z][a-z0-9_]{0,63}$/.test(key)||['constructor','prototype','__proto__'].includes(key))throw new Error('invalid_object_reference');
    if(value.kind==='ontology_version'&&(!/^[1-9][0-9]{0,5}$/.test(value.id)||Number(value.id)>100000))throw new Error('invalid_object_reference');
  }
  return 'ml:v1:' + parts.join(':');
}
export function parseObjectRef(value: string): ObjectRef {
  const [prefix,version,kind,...parts]=value.split(':');
  if(prefix!=='ml'||version!=='v1'||!objectKinds.includes(kind as ObjectKind)||parts.some(p=>!coordinate.test(p)))throw new Error('invalid_object_reference');
  const count=kind==='run'?3:kind.endsWith('_version')?2:1;
  if(parts.length!==count)throw new Error('invalid_object_reference');
  const result={kind:kind as ObjectKind,id:parts.at(-1)!,...(count>=2?{parentId:parts.at(-2)!}:{}),...(count===3?{agentId:parts[0]}:{})};
  objectRef(result);return result;
}
export const dataMapSchema = {
  schemaVersion: 1,
  types: objectKinds.map(kind=>({kind,source:kind==='run'?'runtime':kind==='knowledge_object'?'knowledge':['feedback','task','release_observation'].includes(kind)||kind.startsWith('ontology_')||isImprovementEvidenceKind(kind)?'core':'apps',discovery:kind.endsWith('_version')?'parent':kind==='run'||kind==='release_observation'||isImprovementEvidenceKind(kind)?'reference':'list'})),
  relations: [
    {kind:'proposes',from:['feedback'],to:['task']},
    {kind:'version_of',from:['app_version','agent_version','ontology_version'],to:['app','agent','ontology_model']},
    {kind:'sourced_from',from:['ontology_model','ontology_version'],to:['app']},
    {kind:'current_version',from:['ontology_model'],to:['ontology_version']},
    {kind:'references_model',from:['ontology_version'],to:['ontology_version']},
    {kind:'reports_on',from:['feedback'],to:['app','agent','run','knowledge_object']},
    {kind:'merged_into',from:['feedback'],to:['feedback']},
    {kind:'executed_by',from:['run'],to:['agent']},
    {kind:'uses_version',from:['run'],to:['agent_version']},
    {kind:'has_observation',from:['feedback','task'],to:['release_observation']},
    {kind:'observes_release',from:['release_observation'],to:['app_version']},
    {kind:'has_delivery',from:['task'],to:['improvement_delivery']},
    {kind:'uses_run',from:['improvement_delivery'],to:['run']},
    {kind:'has_acceptance',from:['task'],to:['improvement_acceptance']},
    {kind:'accepts_delivery',from:['improvement_acceptance'],to:['improvement_delivery']},
    {kind:'uses_acceptance',from:['release_observation'],to:['improvement_acceptance']},
    {kind:'checks_candidate',from:['improvement_delivery','improvement_acceptance'],to:['improvement_verification']},
    {kind:'has_verification',from:['task'],to:['improvement_verification']},
    {kind:'recurs_after',from:['feedback'],to:['release_observation']},
    {kind:'contains',from:['knowledge_object'],to:['knowledge_object']}
  ],
  actions: ['read'],
  pagination: {pageSize:50,emptyContinuationPages:true,sourceCursorLifetimeSeconds:900,sourceCursors:'opaque-user-bound'},
  referenceScope: 'installation',
  ontologyScope: 'published-contract-metadata-only; MCP also requires workspace:ontology:read',
  releaseObservationScope: 'author-only outcome metadata with current Apps access; MCP also requires workspace:improvements:read',
  improvementEvidenceScope: 'author-only metadata; MCP also requires workspace:improvements:read. Verification checks the candidate, not the deployed artifact.',
  knowledgeScope: 'file and folder metadata for currently readable objects; MCP also requires workspace:knowledge:read',
  authority: 'source-service'
} as const;
