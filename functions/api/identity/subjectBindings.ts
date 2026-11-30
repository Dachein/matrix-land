import { HttpError, requireDb } from '../http.ts';
import {readAuthWorkerSessionPrincipal,requireAuthWorkerConfigured} from './authSessionClient.ts';
import {resolveCurrentUserFromAuthPrincipal} from './currentUser.ts';
import type {PagesContext} from '../env.ts';

export async function resolveBoundPortalUser(context:PagesContext){
 requireAuthWorkerConfigured(context.env);
 const principal=await readAuthWorkerSessionPrincipal(context.request,context.env);
 if(!principal)throw new HttpError(401,'not_authenticated');
 const user=await resolveCurrentUserFromAuthPrincipal(context,principal);
 await bindImprovementSubject(requireDb(context.env.DB),principal.userId,user.id);
 return user;
}


/** Records an explicit authenticated subject binding; never infer it from email. */
export async function bindImprovementSubject(db: D1Database, authSubject: string, userId: string) {
  await db.prepare('INSERT INTO improvement_auth_subjects(auth_subject,user_id,created_at) VALUES(?,?,?) ON CONFLICT(auth_subject) DO NOTHING')
    .bind(authSubject,userId,new Date().toISOString()).run();
  const binding = await db.prepare('SELECT user_id AS userId FROM improvement_auth_subjects WHERE auth_subject = ?').bind(authSubject).first<{userId:string}>();
  if (binding?.userId !== userId) throw new HttpError(409, 'improvement_identity_binding_conflict');
}

export async function improvementUserForSubject(db: D1Database, subject: string) {
  const user = await db.prepare(`SELECT users.id, users.status FROM users WHERE users.id = COALESCE(
    (SELECT user_id FROM improvement_auth_subjects WHERE auth_subject = ?), ?)`).bind(subject,subject).first<{id:string;status:string}>();
  if (!user) throw new HttpError(409, 'improvement_portal_identity_required');
  if (user.status !== 'active') throw new HttpError(403, 'user_inactive');
  return {id:user.id};
}
