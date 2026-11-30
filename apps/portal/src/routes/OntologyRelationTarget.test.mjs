import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

test('relation editor renders local and loading remote targets before any model response arrives',async()=>{
 const dir=await mkdtemp(join(process.cwd(),'.tmp-relation-editor-'));
 try{
  const outfile=join(dir,'editor.mjs');
  await build({stdin:{contents:`import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {OntologyRelationTarget} from './apps/portal/src/routes/OntologyRelationTarget';export const render=props=>renderToStaticMarkup(React.createElement(OntologyRelationTarget,props));`,resolveDir:process.cwd(),loader:'tsx'},outfile,bundle:true,packages:'external',platform:'node',format:'esm',loader:{'.css':'empty'},logLevel:'silent',plugins:[{name:'test-copy',setup(build){build.onResolve({filter:/\/i18n$/},()=>({path:'copy',namespace:'copy'}));build.onLoad({filter:/.*/,namespace:'copy'},()=>({contents:'export const useI18n=()=>({t:key=>key,locale:"en"});'}));}}]});
  const {render}=await import(pathToFileURL(outfile).href);
  const relation={key:'self',label:'Self',fromType:'customer',fromProperty:'id',toType:'customer',cardinality:'one'},types=[{key:'customer',label:'Customer',keyProperty:'id',dataset:'customers',properties:[]}];
  for(const target of [relation,{...relation,targetModel:{key:'remote',version:1}}]){
   const html=render({relation:target,types,onChange(){}});assert.match(html,/Customer|customer/);assert.match(html,/ontology.link.targetModel/);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});
