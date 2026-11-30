import test from 'node:test';import assert from 'node:assert/strict';
import {updateOntologyType} from './editor.ts';import {ontologyDefinitionSchema} from '../../shared/ontology.ts';
test('renaming a type and identifier preserves a valid connected draft without changing source mappings',()=>{
 const initial={schemaVersion:1,label:'Customers',description:'',sourceAppRef:'ml:v1:app:crm',types:[{key:'customer',label:'Customer',dataset:'customers',keyProperty:'id',properties:[{key:'id',label:'ID',type:'string',required:true,sourceField:'external_id'}]}],relations:[{key:'self',label:'Self',fromType:'customer',fromProperty:'id',toType:'customer',cardinality:'one'}],actions:[{key:'review',label:'Review',targetType:'customer',effect:'read',approval:'required',execution:'unbound',inputs:[]}]};
 const renamedType=updateOntologyType(initial,0,{key:'account'});assert.equal(ontologyDefinitionSchema.safeParse(renamedType).success,true);
 const renamedField=updateOntologyType(renamedType,0,{properties:[{...renamedType.types[0].properties[0],key:'account_id'}]});assert.equal(ontologyDefinitionSchema.safeParse(renamedField).success,true);assert.equal(renamedField.types[0].keyProperty,'account_id');assert.equal(renamedField.relations[0].fromProperty,'account_id');assert.equal(renamedField.actions[0].targetType,'account');assert.equal(renamedField.types[0].properties[0].sourceField,'external_id');assert.equal(initial.types[0].keyProperty,'id');assert.equal(initial.types[0].key,'customer');
});
test('renaming a local type never renames a pinned target model type',()=>{
 const initial={types:[{key:'customer',keyProperty:'id',properties:[{key:'id'}]}],relations:[{key:'remote',fromType:'customer',fromProperty:'id',toType:'customer',targetModel:{key:'crm',version:1}}],actions:[]};
 const changed=updateOntologyType(initial,0,{key:'account'});
 assert.equal(changed.relations[0].fromType,'account');assert.equal(changed.relations[0].toType,'customer');assert.deepEqual(changed.relations[0].targetModel,{key:'crm',version:1});
});
