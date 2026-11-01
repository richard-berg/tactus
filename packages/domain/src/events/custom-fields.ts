// Custom-field events (#116). Payloads carry IDs, the entity, and column names only: never labels'
// history, option values, or any custom value.
import { z } from 'zod';
import {
  CUSTOM_FIELD_ENTITIES,
  CUSTOM_FIELD_UPDATABLE_FIELDS,
} from '../custom-fields.ts';
import { defineEvent } from './define.ts';

export const customFieldDefined = defineEvent('custom_field.defined', {
  fieldId: z.uuid(),
  entity: z.enum(CUSTOM_FIELD_ENTITIES),
});

export const customFieldUpdated = defineEvent('custom_field.updated', {
  fieldId: z.uuid(),
  changed: z.array(z.enum(CUSTOM_FIELD_UPDATABLE_FIELDS)),
});

export const customFieldRetired = defineEvent('custom_field.retired', {
  fieldId: z.uuid(),
});

export const customFieldEvents = [
  customFieldDefined,
  customFieldUpdated,
  customFieldRetired,
] as const;
