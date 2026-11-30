import {resolveBoundPortalUser} from '../identity/subjectBindings.ts';
import { createForumServices } from '../forum/api.ts';
import { createMateRuntimeServices } from '../mateRuntime/api.ts';
import { createImprovementsApi } from './service.ts';
import {createImprovementReleaseObservationsApi} from './releaseObservations.ts';
import {readAppReleaseEvidence} from './releaseSource.ts';
import { createImprovementDeliveriesApi } from './deliveries.ts';
import { createImprovementExecutionsApi } from './executions.ts';
import {createImprovementVerificationApi} from './verification.ts';
import {dispatchVerification} from './verificationDispatch.ts';
import type {PagesContext} from '../env.ts';

export function createImprovementsServices() {
  const { forumApi } = createForumServices();
  const { matePreviewSessionApi } = createMateRuntimeServices();
  return {improvementReleaseObservationsApi:createImprovementReleaseObservationsApi({
    resolveCurrentUser:resolveBoundPortalUser,readRelease:readAppReleaseEvidence
  }),improvementVerificationApi:{
    ...createImprovementVerificationApi({resolveCurrentUser:resolveBoundPortalUser,enabled:context=>context.env.WORKSPACE_VERIFICATION_ENABLED==='1'}),
    async execute(context:PagesContext,id:string,requestId:string){
      const user=await resolveBoundPortalUser(context);return dispatchVerification(context,user.id,id,requestId);
    }
  }, improvementExecutionsApi:createImprovementExecutionsApi({
    resolveCurrentUser:resolveBoundPortalUser,
    runtime:(context,reference,action,input)=>matePreviewSessionApi.improvementTask(context,reference,action,input)
  }), improvementDeliveriesApi: createImprovementDeliveriesApi({
    resolveCurrentUser: resolveBoundPortalUser,
    readRun: (context,reference) => matePreviewSessionApi.readFeedbackRun(context,reference)
  }), improvementsApi: createImprovementsApi({
    resolveCurrentUser: resolveBoundPortalUser,
    async resolveSource(context, reference) {
      if (reference.kind === 'forum_topic') {
        const { discussion } = await forumApi.getForumTopic(context, reference.topicId);
        return { title: discussion.title, content: discussion.body ?? discussion.excerpt };
      }
      const run = await matePreviewSessionApi.readFeedbackRun(context, reference);
      return { title: reference.runId, content: JSON.stringify({ mateId: reference.mateId, ...run }, null, 2) };
    }
  }) };
}
