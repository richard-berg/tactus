import type {
  ReportKindRegistry,
  ReportScheduleRow,
  ReportSubject,
} from '@tactus/notify';
import type { Clock, Temporal, TimeContext } from '@tactus/clock';
import type { Actor, DbExecutor } from '@tactus/db';
import type { ReplayMailer } from './evaluation/replay.ts';
import type { ImportRegistry } from './import/registry.ts';
import type { NotificationSender } from './notify/delivery.ts';
import type { TemplateTestMail } from './notify/template-preview.ts';
import type { EventSource } from '@tactus/domain';

export interface CommandContext extends TimeContext {
  /** A lowercase UUID. Jobs and scripts mint one per run. */
  readonly requestId: string;
  readonly actor: Actor;
  /** The tenant for `org` commands; `null` for `platform` commands. */
  readonly orgId: string | null;
  readonly source: EventSource;
  readonly imports?: ImportRegistry;
}

/** What `authorize` and `handler` see: the context, plus the command's frozen instant. */
export interface HandlerContext extends Omit<
  CommandContext,
  'clock' | 'wallClock' | 'timeTravel'
> {
  /** A `FixedClock` at `now`, so `clock.now()` and `uuidv7(clock)` agree with `tactus.now`. */
  readonly clock: Clock;
  readonly now: Temporal.Instant;
  /** Injected by the composition root. Never populated from request or queue input. */
  readonly reports?: ReportKindRegistry;
  readonly replayMailer?: ReplayMailer;
  readonly templateTestMail?: TemplateTestMail;
  /** Only job runners inject this. Never populated from the job payload. */
  readonly job?: {
    attempt: number;
    sendNotification?: NotificationSender;
    /** The worker evaluates access on its wall clock after the delivery locks. */
    checkReportAccess?: (
      tx: DbExecutor,
      schedule: ReportScheduleRow,
      subject: ReportSubject,
      orgPersonId: string,
    ) => Promise<boolean>;
  };
}
