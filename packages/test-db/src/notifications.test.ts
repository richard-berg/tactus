import {
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  schema,
  WIPE_POLICY,
} from '@tactus/db';
import { TEMPLATE_KINDS } from '@tactus/domain';
import { expect } from 'vitest';
import { dbTest } from './index.ts';

dbTest(
  'message_template is classified, audited, isolated, and enforces the domain kinds',
  async ({ db }) => {
    expect(checkSchema(schema)).toEqual([]);
    expect(await checkRlsCoverage(db)).toEqual([]);
    expect(await checkAuditCoverage(db)).toEqual([]);
    expect(WIPE_POLICY['message_template']).toBe('purge');
    const { rows } = await db.query<{ definition: string }>(
      "select pg_get_constraintdef(oid) as definition from pg_constraint where conname='message_template_kind_check'",
    );
    const definition = rows[0]?.definition ?? '';
    expect(
      [...definition.matchAll(/'([^']+)'::text/g)].map((match) => match[1]),
    ).toEqual(TEMPLATE_KINDS);
  },
);
