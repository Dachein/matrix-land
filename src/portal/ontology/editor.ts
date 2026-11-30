import type {OntologyDefinition} from '../../shared/ontology';
/** Rename identifiers together with references within this draft; never rewrite source field mappings. */
export function updateOntologyType(definition:OntologyDefinition,index:number,change:Partial<OntologyDefinition['types'][number]>):OntologyDefinition{
 const previous=definition.types[index],next={...previous,...change};
 const renamedFields=new Map<string,string>();
 if(change.properties&&change.properties.length===previous.properties.length)previous.properties.forEach((field,i)=>{if(field.key!==change.properties![i].key)renamedFields.set(field.key,change.properties![i].key);});
 if(change.properties&&!change.keyProperty){next.keyProperty=renamedFields.get(previous.keyProperty)??previous.keyProperty;if(!next.properties.some(p=>p.key===next.keyProperty))next.keyProperty=next.properties[0]?.key??'';}
 return{...definition,types:definition.types.map((type,i)=>i===index?next:type),relations:definition.relations.map(relation=>({...relation,fromType:relation.fromType===previous.key?next.key:relation.fromType,toType:!relation.targetModel&&relation.toType===previous.key?next.key:relation.toType,fromProperty:relation.fromType===previous.key?renamedFields.get(relation.fromProperty)??relation.fromProperty:relation.fromProperty})),actions:definition.actions.map(action=>action.targetType===previous.key?{...action,targetType:next.key}:action)};
}
