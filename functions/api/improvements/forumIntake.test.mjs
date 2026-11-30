import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TestD1} from '../../../tests/integrations/fixtures.mjs';
import {createForumApi} from '../forum/service.ts';
import {createAutomaticIntakeApi} from './automatic.ts';
import {createImprovementsApi} from './service.ts';
import {bindImprovementSubject} from './identity.ts';
import {callPublicMcpTool} from '../../../workers/mcp/src/tools.ts';

function fixture(t) {
  const db = new TestD1('schemas/core/0001_initial.sql');
  const sql = db.database;
  t.after(() => sql.close());
  for (const migration of ['0004_improvements','0005_improvement_sources','0006_improvement_intake_merges','0011_automatic_improvement_intake','0013_forum_improvement_intake']) {
    sql.exec(readFileSync(`schemas/core/${migration}.sql`, 'utf8'));
  }
  sql.exec(`PRAGMA foreign_keys=ON;
    INSERT INTO teams(id,name,slug) VALUES('team','Test team','test');
    INSERT INTO users(id,team_id,name,email) VALUES
      ('alice','team','Alice','alice@portal.test'),('bob','team','Bob','bob@portal.test');
    INSERT INTO forum_categories(id,name,slug) VALUES('category','Platform Help','platform-help');`);
  const env = {DB:db,WORKSPACE_MODULES_JSON:'["discussions"]'};
  const context = (path, input, {user='alice',modules=env.WORKSPACE_MODULES_JSON,headers={},key=crypto.randomUUID()}={}) => ({
    user, env:{...env,WORKSPACE_MODULES_JSON:modules},
    request:new Request('https://portal.test'+path,{
      method:input?'POST':'GET',
      headers:{'content-type':'application/json','idempotency-key':key,origin:'https://portal.test',...headers},
      ...(input?{body:JSON.stringify(input)}:{})
    })
  });
  const identity = async ctx => ({id:ctx.user,email:ctx.user+'@portal.test',name:ctx.user,role:'member',team:'Test team'});
  const forum = createForumApi({
    audit:async()=>{},currentUserTeamId:async()=> 'team',emitActivityEvent:async()=>{},
    excerpt:value=>value.slice(0,180),httpError:(status,message)=>Object.assign(Error(message),{status}),
    readBody:request=>request.json(),refreshUserJourneyState:async()=>{},requireDb:value=>value,
    requireText:value=>value,resolveCurrentUser:identity,sanitizeTags:()=>[],userProfileColumns:async()=>({})
  });
  const policyApi = createAutomaticIntakeApi(identity,'forum');
  const policy = (change={},options) => policyApi.update(context('/api/improvements/automatic-intake/forum',{
    enabled:true,locale:'zh-CN',baseRevision:0,confirmed:true,...change
  },options));
  const publish = (input={},options) => forum.createForumTopic(context('/api/forum/topics',{
    title:'Specific source title',body:'Body kept solely on the discussion',categoryId:'category',topicType:'help',...input
  },options));
  const improvements = createImprovementsApi({resolveCurrentUser:identity,async resolveSource(ctx,ref){
    const {discussion}=await forum.getForumTopic(ctx,ref.topicId);
    return {title:discussion.title,content:discussion.body??discussion.excerpt};
  }});
  return {db,sql,env,context,identity,policy,publish,policyApi,improvements};
}

test('forum collection opts in independently and reads only the author’s current discussion',async t=>{
  const f=fixture(t);
  const read=(user)=>f.policyApi.read(f.context('/api/improvements/automatic-intake/forum',undefined,{user}));
  assert.deepEqual(await read('alice'),{policy:{revision:0,enabled:false,locale:'en',enabledSince:null},forumAvailable:true});
  await f.publish({title:'Topic before opt-in'});
  await assert.rejects(()=>f.policy({}, {modules:'["mate"]'}),{status:409,message:'improvement_forum_not_enabled'});
  await assert.rejects(()=>f.policy({}, {headers:{origin:'https://other.test'}}),{status:403});
  await assert.rejects(()=>f.policy({confirmed:false}),{status:400});
  const saved=await f.policy({}, {key:'forum-policy-1'});
  assert.equal((await f.policy({}, {key:'forum-policy-1'})).replayed,true);
  assert.equal(saved.policy.revision,1);
  const runtime=createAutomaticIntakeApi(f.identity);
  assert.equal((await runtime.read(f.context('/api/improvements/automatic-intake',undefined,{modules:'["mate"]'}))).policy.enabled,false);
  assert.equal((await read('bob')).policy.enabled,false);
  await f.publish({title:'Anonymous help',anonymous:true,anonymousPersona:'morning-owl'});
  await f.publish({title:'Ordinary question',topicType:'question'});
  await f.publish({title:'Topic from another user'},{user:'bob'});
  const source=await f.publish();
  const alice=f.context('/api/improvements'),bob=f.context('/api/improvements',undefined,{user:'bob'});
  const list=await f.improvements.list(alice);
  assert.equal(list.signals.length,1);
  const signal=list.signals[0];
  assert.equal(signal.title,'论坛求助反馈');
  assert.equal(signal.status,'received');
  assert.deepEqual(JSON.parse(signal.intakeContext),{eventKind:'forum.feedback.created',topicId:source.id,policyRevision:1});
  assert.deepEqual((await f.improvements.list(bob)).signals,[]);
  const detail=await f.improvements.detail(alice,signal.id);
  assert.equal(detail.task,null);
  assert.equal(detail.sources.length,1);
  assert.equal(detail.sources[0].reference.topicId,source.id);
  assert.equal(f.sql.prepare('SELECT snapshot_json FROM improvement_sources').get().snapshot_json,'{"projection":"live_forum_topic"}');
  assert.equal(JSON.stringify(detail).includes('Body kept'),false);
  const sourceId=detail.sources[0].id;
  assert.equal((await f.improvements.readSource(alice,signal.id,sourceId)).snapshot.content,'Body kept solely on the discussion');
  await assert.rejects(()=>f.improvements.readSource(bob,signal.id,sourceId),{status:404});
  f.sql.prepare('UPDATE forum_posts SET body_markdown=? WHERE topic_id=?').run('Updated content',source.id);
  const current=await f.improvements.readSource(alice,signal.id,sourceId);
  assert.equal(current.live,true);
  assert.equal(current.snapshot.content,'Updated content');
  f.sql.prepare('UPDATE forum_topics SET is_anonymous=1 WHERE id=?').run(source.id);
  await assert.rejects(()=>f.improvements.readSource(alice,signal.id,sourceId),{status:404});
  f.sql.prepare('UPDATE forum_topics SET is_anonymous=0 WHERE id=?').run(source.id);
  f.sql.prepare("UPDATE forum_topics SET status='deleted' WHERE id=?").run(source.id);
  await assert.rejects(()=>f.improvements.readSource(alice,signal.id,sourceId),{status:404});
  await f.policy({enabled:false,baseRevision:1},{modules:'[]'});
  await f.publish({title:'Topic after disable'});
  assert.equal((await f.improvements.list(alice)).signals.length,1);
  assert.throws(()=>f.sql.exec('DELETE FROM improvement_forum_intake_policy_events'),/immutable/);
});

test('MCP collection requires both scopes, a matching subject and a new eligible topic',async t=>{
  const f=fixture(t);
  await f.policy({locale:'en'});
  const principal={sub:'alice',email:'alice@portal.test',scopes:['workspace:forum:write','workspace:improvements:write']};
  const post=(actor,title,key)=>callPublicMcpTool('forum_write',{
    action:'create_topic',title,bodyMarkdown:'Particular product feedback',categorySlug:'platform-help',topicType:'idea',idempotencyKey:key
  },f.env,actor);
  await post({...principal,scopes:['workspace:forum:write']},'Forum scope only','forum-scope-only');
  await post({...principal,sub:'unbound-subject'},'Unbound subject','forum-unbound-1');
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM improvement_signals').get().n,0);
  await bindImprovementSubject(f.db,'bound-subject','alice');
  const actor={...principal,sub:'bound-subject'};
  const posted=await post(actor,'Authorized idea','forum-mcp-idea-1');
  const replay=await post(actor,'Authorized idea','forum-mcp-idea-1');
  assert.equal(replay.topic.id,posted.topic.id);
  const list=await f.improvements.list(f.context('/api/improvements'));
  assert.equal(list.signals.length,1);
  assert.equal(list.signals[0].intakeKind,'mcp');
  assert.equal(list.signals[0].title,'Forum improvement idea');
  assert.equal(JSON.parse(list.signals[0].intakeContext).topicId,posted.topic.id);
});

test('a failed source write cannot commit an orphan report or a partial topic publication',async t=>{
  const f=fixture(t);
  await f.policy();
  f.sql.exec(`CREATE TRIGGER fail_test_capture BEFORE INSERT ON improvement_sources
    BEGIN SELECT RAISE(ABORT,'fixture_capture_failed'); END;`);
  await assert.rejects(()=>f.publish(),/fixture_capture_failed/);
  for(const table of ['forum_topics','forum_posts','improvement_signals','improvement_events','improvement_sources']){
    assert.equal(f.sql.prepare(`SELECT count(*) AS n FROM ${table}`).get().n,0,table);
  }
});
