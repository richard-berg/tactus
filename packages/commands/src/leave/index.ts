// Leave of absence (#117). Each command's logic is also exported as a transaction-level operation,
// `(tx, ctx, input) => output`, for #121 and #41. `applyApprovedLeaves()` is an operation with no
// command, called by #32's event commands (decision 5).
export {
  applyApprovedLeaves,
  approveLeave,
  approveLeaveCommand,
  denyLeave,
  denyLeaveCommand,
  requestLeave,
  requestLeaveCommand,
  withdrawLeave,
  withdrawLeaveCommand,
} from './leaves.ts';

import {
  approveLeaveCommand,
  denyLeaveCommand,
  requestLeaveCommand,
  withdrawLeaveCommand,
} from './leaves.ts';

export const leaveCommands = [
  requestLeaveCommand,
  approveLeaveCommand,
  denyLeaveCommand,
  withdrawLeaveCommand,
] as const;
