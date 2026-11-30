import assert from 'node:assert/strict';
import {test} from 'node:test';
import {selectDelegationTargets} from './mateDelegation.ts';

test('selection retains saved release pins until an explicit replacement',()=>{
 const saved={targets:[{mateId:'worker-a',releaseId:'old-release'}],maxChildren:2};
 const available=[{mateId:'worker-a',releaseId:'new-release'},{mateId:'worker-b',releaseId:'release-b'}];
 assert.deepEqual(selectDelegationTargets(saved,['worker-a','worker-b'],available),{targets:[...saved.targets,{mateId:'worker-b',releaseId:'release-b'}],maxChildren:2});
 assert.deepEqual(selectDelegationTargets(saved,['worker-a'],[]),saved);
 assert.deepEqual(selectDelegationTargets(saved,[],available).targets,[]);
 assert.throws(()=>selectDelegationTargets(saved,['unknown'],available));
 assert.throws(()=>selectDelegationTargets(saved,['worker-a','worker-a'],available));
 assert.throws(()=>selectDelegationTargets(saved,Array.from({length:9},(_,i)=>'worker-'+i),available));
 assert.equal(saved.targets[0].releaseId,'old-release');
});
