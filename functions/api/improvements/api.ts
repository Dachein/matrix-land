import { resolveCurrentUserFromAuthPrincipal } from '../identity/index.ts';
import { readAuthWorkerSessionPrincipal, requireAuthWorkerConfigured } from '../identity/authSessionClient.ts';
import { HttpError, requireDb } from '../http.ts';
import { bindImprovementSubject } from './identity.ts';
import { createForumServices } from '../forum/api.ts';
import { createMateRuntimeServices } from '../mateRuntime/api.ts';
import { createImprovementsApi } from './service.ts';

export function createImprovementsServices() {
  const { forumApi } = createForumServices();
  const { matePreviewSessionApi } = createMateRuntimeServices();
  return { improvementsApi: createImprovementsApi({
    async resolveCurrentUser(context) {
      requireAuthWorkerConfigured(context.env);
      const principal = await readAuthWorkerSessionPrincipal(context.request, context.env);
      if (!principal) throw new HttpError(401, 'not_authenticated');
      const user = await resolveCurrentUserFromAuthPrincipal(context, principal);
      await bindImprovementSubject(requireDb(context.env.DB), principal.userId, user.id);
      return user;
    },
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
