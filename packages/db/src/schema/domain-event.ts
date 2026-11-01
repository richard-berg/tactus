// The domain event log (ADR-022, #28). Rows are written only by `tx.emit()` in @tactus/commands; see
// "Domain events" in packages/db/README.md. The `source` and `actor_kind` checks are in migrations
// (0006_command_layer, widened by 0009_system_actor), because their lists come from code
// (`EVENT_SOURCES`, `ACTOR_KINDS`) and Drizzle Kit can't inline bound values into a CHECK;
// `checkCommandLayer()` reports any drift.
import { bigint, integer, jsonb, text, uuid } from 'drizzle-orm/pg-core';
import {
  dataClass,
  tenantIndex,
  tenantTable,
  tenantUniqueIndex,
} from '../conventions.ts';
import { instant } from '../temporal.ts';
import { actorPurposeCheck } from './audit.ts';

export const domainEvent = tenantTable(
  'domain_event',
  {
    type: dataClass('directory', text('type').notNull()),
    /** The event minus `type`, as its definition parsed it. Holds only `directory` data (C2). */
    payload: dataClass('directory', jsonb('payload').notNull()),
    source: dataClass('directory', text('source').notNull()),
    /** The command's `type`, such as `production.create`. */
    command: dataClass('directory', text('command').notNull()),
    /** 1, 2, 3, … in emit order within one `runCommand()` call, across orgs. */
    seq: dataClass('directory', integer('seq').notNull()),
    actorKind: dataClass('directory', text('actor_kind')),
    actorId: dataClass('directory', uuid('actor_id')),
    /** A `system` actor's purpose (#114); NULL for every other kind. */
    actorPurpose: dataClass('directory', text('actor_purpose')),
    requestId: dataClass('directory', uuid('request_id')),
    /** `pg_current_xact_id()`, computed in the INSERT; joins to `audit_log.xact_id`. */
    xactId: dataClass(
      'directory',
      bigint('xact_id', { mode: 'bigint' }).notNull(),
    ),
    /** The command's instant: the same value as `tactus.now`. */
    occurredAt: dataClass('directory', instant('occurred_at').notNull()),
  },
  (t) => [
    tenantIndex(t, 'domain_event_xact_idx').on(t.xactId),
    tenantIndex(t, 'domain_event_type_idx').on(t.type, t.occurredAt),
    tenantUniqueIndex(t, 'domain_event_xact_seq_key').on(t.xactId, t.seq),
    actorPurposeCheck('domain_event', t),
  ],
);
