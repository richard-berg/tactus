// Custom fields (#116). Each command's logic is also exported as a transaction-level operation,
// `(tx, ctx, input) => output`, so #41's seeding and #51's import commit can call several in one
// command. `validateCustomValues()` is shared with every entity that has a `custom` column (#32).
export {
  defineCustomField,
  defineCustomFieldCommand,
  DefineCustomFieldInput,
  retireCustomField,
  retireCustomFieldCommand,
  RetireCustomFieldInput,
  updateCustomField,
  updateCustomFieldCommand,
  UpdateCustomFieldInput,
} from './definitions.ts';
export {
  CUSTOM_VALUE_REJECTIONS,
  invalidCustomField,
  sameCustomValue,
  validateCustomValues,
} from './validate.ts';
export type { CustomValueRejection } from './validate.ts';

import {
  defineCustomFieldCommand,
  retireCustomFieldCommand,
  updateCustomFieldCommand,
} from './definitions.ts';

export const customFieldCommands = [
  defineCustomFieldCommand,
  updateCustomFieldCommand,
  retireCustomFieldCommand,
] as const;
