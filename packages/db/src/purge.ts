import { getTableName, is, sql, type SQL } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { tableKind } from './conventions.ts';
import * as product from './schema/index.ts';

export type WipeAction =
  'purge' | 'keep' | { keep: true; clear: readonly string[] };
type Policy = Readonly<Record<string, WipeAction>>;
export const WIPE_HISTORY_TABLES = ['audit_log', 'domain_event'] as const;
export const WIPE_POLICY: Policy = {
  org_settings: {
    keep: true,
    clear: ['leave_attendance_value_id', 'help_position_id'],
  },
  policy_binding: 'keep',
  mail_allowlist_entry: 'keep',
  captured_mail: 'purge',
  message_template: 'purge',
  notification: 'purge',
  notification_delivery: 'purge',
  reminder_rule: 'purge',
  reminder_run: 'purge',
  reminder_skip: 'purge',
  report_schedule: 'purge',
  pipeline_section: 'purge',
  report_run: 'purge',
  import_profile: 'keep',
  import_source: 'keep',
  import_run: 'keep',
  import_decision: 'keep',
  import_review_item: 'purge',
  import_review_cluster: 'purge',
  external_ref: 'purge',
  org_person: 'purge',
  custom_field_def: 'purge',
  ensemble: 'purge',
  section: 'purge',
  section_assignment: 'purge',
  season: 'purge',
  position: 'purge',
  position_holder: 'purge',
  person_group: 'purge',
  group_membership: 'purge',
  role_assignment: 'purge',
  audience_member: 'purge',
  audience_refresh: 'purge',
  event_type: 'purge',
  production: 'purge',
  event: 'purge',
  audition: 'purge',
  audition_stage_def: 'purge',
  roster_state_def: 'purge',
  roster_entry: 'purge',
  roster_event_override: 'purge',
  production_section_override: 'purge',
  attendance: 'purge',
  attendance_value_def: 'purge',
  rsvp: 'purge',
  leave: 'purge',
  escalation_ladder: 'purge',
  escalation_step: 'purge',
  attendance_policy_version: 'purge',
  attendance_policy_adoption: 'purge',
};

export interface WipeResult {
  deleted: Record<string, number>;
  cleared: Record<string, number>;
  eventsDeleted: number;
  auditDeleted: number;
}

type Schema = Record<string, unknown>;

function inspect(schema: Schema, policy: Policy) {
  const tables = new Map<string, ReturnType<typeof getTableConfig>>();
  const problems: string[] = [];
  for (const table of Object.values(schema)) {
    if (!is(table, PgTable)) continue;
    const name = getTableName(table);
    if (
      tableKind(table) !== 'tenant' ||
      WIPE_HISTORY_TABLES.some((t) => t === name)
    ) {
      if (Object.hasOwn(policy, name))
        problems.push(`${name}: global or history table`);
      continue;
    }
    tables.set(name, getTableConfig(table));
    if (!Object.hasOwn(policy, name))
      problems.push(`${name}: missing wipe policy`);
  }
  for (const name of Object.keys(policy)) {
    if (
      !tables.has(name) &&
      !Object.values(schema).some(
        (t) => is(t, PgTable) && getTableName(t) === name,
      )
    )
      problems.push(`${name}: unknown table`);
  }
  const order: string[] = [];
  const visiting = new Set<string>();
  const done = new Set<string>();
  function visit(name: string) {
    if (done.has(name)) return;
    if (visiting.has(name)) {
      problems.push(`${name}: cycle among purge tables`);
      return;
    }
    const config = tables.get(name);
    const action = policy[name];
    if (!config || !action) return;
    visiting.add(name);
    const clear = typeof action === 'object' ? action.clear : [];
    for (const key of clear) {
      const column = config.columns.find((c) => c.name === key);
      if (!column) problems.push(`${name}.${key}: unknown clear column`);
      else if (column.notNull)
        problems.push(`${name}.${key}: clear column is NOT NULL`);
    }
    for (const fk of config.foreignKeys) {
      const ref = fk.reference();
      const parent = getTableName(ref.foreignTable);
      if (policy[parent] !== 'purge') continue;
      if (action === 'purge') {
        if (parent !== name) visit(parent);
      } else {
        for (const c of ref.columns) {
          if (c.name !== 'org_id' && !clear.includes(c.name))
            problems.push(
              `${name}.${c.name}: reference to ${parent} must be cleared`,
            );
        }
      }
    }
    visiting.delete(name);
    done.add(name);
    if (action === 'purge') order.push(name);
  }
  for (const name of tables.keys()) visit(name);
  return { tables, problems, order: order.reverse() };
}

export function checkWipePolicy(
  schema: Schema,
  policy: Policy = WIPE_POLICY,
): string[] {
  return inspect(schema, policy).problems;
}

function checked(schema: Schema, policy: Policy) {
  const result = inspect(schema, policy);
  if (result.problems.length) throw new Error('invalid wipe policy');
  return result;
}

export function wipeOrder(
  schema: Schema,
  policy: Policy = WIPE_POLICY,
): string[] {
  return checked(schema, policy).order;
}

export type KeptRows = Readonly<Record<string, readonly string[]>>;

// Only trusted schema metadata supplies identifiers. A command supplies IDs as bound values.
export function wipeStatements(
  orgId: string,
  keepRows: KeptRows,
  schema: Schema = product,
  policy: Policy = WIPE_POLICY,
) {
  const { tables, order } = checked(schema, policy);
  if (Object.keys(keepRows).some((name) => !order.includes(name)))
    throw new Error('only purge tables can keep rows');
  const preflight: SQL[] = [];
  const clear = new Map<string, SQL>();
  const deletes = new Map<string, SQL>();
  const keep: string[] = [];
  for (const [name, action] of Object.entries(policy)) {
    if (action === 'purge') continue;
    keep.push(name);
    if (typeof action === 'object' && action.clear.length) {
      const assignments = action.clear.map(
        (c) => sql`${sql.identifier(c)} = null`,
      );
      clear.set(
        name,
        sql`update public.${sql.identifier(name)} set ${sql.join(assignments, sql`, `)} where org_id=${orgId}`,
      );
    }
  }
  for (const name of order) {
    const ids = keepRows[name] ?? [];
    const table = sql.identifier(name);
    // NO ACTION rejects dangling references itself. CASCADE instead silently removes
    // the kept child, so lock each retained row and check its parents before writing.
    for (const fk of tables.get(name)?.foreignKeys ?? []) {
      if (!ids.length || fk.onDelete !== 'cascade') continue;
      const ref = fk.reference();
      const parent = getTableName(ref.foreignTable);
      if (policy[parent] !== 'purge') continue;
      const terms = ref.columns.map((c, i) => {
        const target = ref.foreignColumns[i];
        if (!target) throw new Error('invalid foreign key');
        return sql`p.${sql.identifier(target.name)}=c.${sql.identifier(c.name)}`;
      });
      preflight.push(sql`select exists (
        select from public.${sql.identifier(parent)} p
        where p.org_id=${orgId} and ${sql.join(terms, sql` and `)}
        and not (p.id=any(${sql.param(keepRows[parent] ?? [])}::uuid[]))
      ) as conflict from public.${table} c
      where c.org_id=${orgId} and c.id=any(${sql.param(ids)}::uuid[]) for update of c`);
    }
    deletes.set(
      name,
      sql`delete from public.${table} where org_id=${orgId}
      and not (id=any(${sql.param(ids)}::uuid[]))`,
    );
  }
  return {
    preflight,
    clear,
    deletes,
    history: sql`select * from public.tactus_purge_org_history(${orgId}::uuid,${sql.param(keep)}::text[])`,
  };
}
