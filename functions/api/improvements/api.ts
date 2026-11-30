import {resolveBoundPortalUser} from '../identity/subjectBindings.ts';
import { createForumServices } from '../forum/api.ts';
import { createMateRuntimeServices } from '../mateRuntime/api.ts';
import { createImprovementsApi } from './service.ts';

export function createImprovementsServices() {
  const { forumApi } = createForumServices();
  const { matePreviewSessionApi } = createMateRuntimeServices();
  return { improvementsApi: createImprovementsApi({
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
