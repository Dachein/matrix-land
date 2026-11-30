import { resolveCurrentUser } from '../identity/index.ts';
import { createImprovementsApi } from './service.ts';
export function createImprovementsServices() {
  return { improvementsApi: createImprovementsApi({ resolveCurrentUser }) };
}
