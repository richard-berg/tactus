// Expression groups (#40). Creating one is `group.create` (../taxonomy/).
export { setGroupExpression, setGroupExpressionCommand } from './expression.ts';
export {
  refreshAllAudiencesCommand,
  refreshOrgAudiencesCommand,
} from './refresh.ts';
export { refreshOrgTask } from './task.ts';

import { setGroupExpressionCommand } from './expression.ts';
import {
  refreshAllAudiencesCommand,
  refreshOrgAudiencesCommand,
} from './refresh.ts';

export const audienceCommands = [
  setGroupExpressionCommand,
  refreshOrgAudiencesCommand,
  refreshAllAudiencesCommand,
] as const;
