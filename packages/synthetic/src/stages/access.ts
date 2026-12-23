import type { AudienceExpression } from '@tactus/domain';
import type { GenerationStage } from './context.ts';

/** Who may sign in (W5): members and admins. */
const LOGIN_ACCESS: AudienceExpression = {
  version: 1,
  root: {
    kind: 'or',
    of: [
      { kind: 'hasRole', role: 'member' },
      { kind: 'hasRole', role: 'org_admin' },
    ],
  },
};

export const accessStage: GenerationStage = {
  name: 'access',
  after: ['org'],
  generate(ctx) {
    ctx.rows.policyBinding.push({
      orgId: ctx.orgId,
      id: ctx.newId(),
      policy: 'login_access',
      audience: LOGIN_ACCESS,
    });
  },
};
