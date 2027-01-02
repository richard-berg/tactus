import type { Context } from 'hono';
import type { AppEnv } from '../context.ts';
import { hourlyLimitResponse } from '../rate-limit/http.ts';
import type { admitCredential } from './access.ts';

type Admission = Awaited<ReturnType<typeof admitCredential>>;

/** Only a quota refusal may disclose its policy. Authorization failures stay separate. */
export function credentialLimitResponse(
  c: Context<AppEnv>,
  { policy, decision }: Extract<Admission, { status: 'limited' }>,
) {
  return hourlyLimitResponse(c, policy, decision);
}
