import test from 'node:test';
import assert from 'node:assert/strict';
import {verificationsClient,VerificationError} from './verifications.ts';
import {draftToSuite,suiteToDraft,verificationRequestState,canUseVerification} from './verificationForms.ts';
import {canAcceptDelivery} from './deliveryReview.ts';
import {verificationZhCN} from '../i18n/resources.verification.zh-CN.ts';
import {verificationEn} from '../i18n/resources.verification.en.ts';

test('verification requests keep authority on the server, encode IDs, and preserve confirmation keys',async t=>{
 const calls=[];t.mock.method(globalThis,'fetch',async(url,init)=>{calls.push({url,...init});return Response.json({});});const controller=new AbortController();
 await verificationsClient.read('signal/one',{before:'run&other=1'},controller.signal);
 await verificationsClient.reserve('signal/one','suite-one','candidate-one','stable-key');await verificationsClient.reserve('signal/one','suite-one','candidate-one','stable-key');
 await verificationsClient.execute('signal/one','run?two');
 assert.equal(calls[0].url,'/api/improvements/signal%2Fone/verifications?before=run%26other%3D1');assert.equal(calls[0].signal,controller.signal);assert.equal(calls[0].credentials,'same-origin');
 assert.deepEqual(calls[1],calls[2]);assert.deepEqual(JSON.parse(calls[1].body),{suiteId:'suite-one',candidateId:'candidate-one',confirmed:true});
 assert.equal(calls[3].url,'/api/improvements/signal%2Fone/verifications/requests/run%3Ftwo/run');assert.deepEqual(JSON.parse(calls[3].body),{});
});
test('error codes are restricted; server details are never displayed as UI messages',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:'verification_dispatch_uncertain',message:'private stack'},{status:502}));
 await assert.rejects(()=>verificationsClient.execute('signal','run'),error=>error instanceof VerificationError&&error.code==='verification_dispatch_uncertain'&&!error.message.includes('private'));
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:'<script>secret</script>'},{status:500}));
 await assert.rejects(()=>verificationsClient.read('signal'),error=>error.code===''&&!error.message.includes('secret'));
});
test('case drafts preserve JSON null and IDs, drop GET bodies, and reject malformed or unbounded expectations',()=>{
 const suite={cases:[{id:'case-one',criterion:'Returns input',request:{method:'POST',path:'/echo',json:null},expected:{status:200,json:null}}]};
 const draft=suiteToDraft(suite);assert.deepEqual(draftToSuite(draft).suite,suite);
 assert.equal(draftToSuite([{...draft[0],method:'GET'}]).suite.cases[0].request.json,undefined);
 assert.equal(draftToSuite([{...draft[0],expected:'{'}]).error,'jsonInvalid');
 assert.equal(draftToSuite([{...draft[0],path:'//external.test'}]).error,'suiteInvalid');
 assert.equal(draftToSuite([{...draft[0],status:'200.5'}]).error,'suiteInvalid');
 assert.equal(draftToSuite([...draft,...draft]).error,'suiteInvalid');
 assert.equal(draftToSuite([{...draft[0],expected:JSON.stringify('x'.repeat(9000))}]).error,'suiteInvalid');
});
test('UI acceptance requires the same latest verified candidate as the report, even when all manual checks pass',()=>{
 const receipt={requestId:'one',state:'passed',candidate:{id:'candidate',sha256:'hash'},suite:{id:'latest',revision:2,sha256:'suite-hash'},result:{outcome:'passed',checks:[]}};
 const view={verificationRequired:true,delivery:{report:{checks:[{outcome:'passed'}],verification:{requestId:'one',candidateSha256:'hash'}},runAvailable:true,verificationAvailable:true,verificationCurrent:true,verification:receipt}};
 assert.equal(canAcceptDelivery(view),true);assert.equal(canUseVerification(receipt,'latest'),true);assert.equal(canUseVerification(receipt,'newer'),false);
 for(const change of [{verificationAvailable:false},{verificationCurrent:false},{verification:null},{verification:{...receipt,state:'failed'}},{verification:{...receipt,candidate:{...receipt.candidate,sha256:'different'}}},{report:{checks:[{outcome:'passed'}]}}])assert.equal(canAcceptDelivery({...view,delivery:{...view.delivery,...change}}),false);
 assert.equal(canAcceptDelivery({verificationRequired:false,delivery:{report:{checks:[{outcome:'passed'}]},runAvailable:true}}),true);
});
test('history states distinguish completed evidence, live leases, expiry and exhausted recovery',()=>{
 const now=Date.parse('2026-11-30T00:00:00Z'),base={outcome:null,expiresAt:'2026-11-30T00:10:00Z',attempts:null,leaseUntil:null};
 assert.equal(verificationRequestState(base,now),'pending');assert.equal(verificationRequestState({...base,attempts:3,leaseUntil:'2026-11-30T00:00:45Z'},now),'running');
 assert.equal(verificationRequestState({...base,attempts:3,leaseUntil:'2026-11-29T23:59:00Z'},now),'exhausted');
 assert.equal(verificationRequestState(base,now+660000),'expired');assert.equal(verificationRequestState({...base,outcome:'passed'},now+660000),'passed');
 assert.deepEqual(Object.keys(verificationZhCN).sort(),Object.keys(verificationEn).sort());
});
