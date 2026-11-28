import { Temporal } from '@tactus/clock';
import { IanaTimeZone, type ProdRef, type SeasonRef } from '@tactus/domain';
import { AudienceError, type AudienceContext } from './types.ts';

export function checkTimeZone(ctx: AudienceContext): void {
  if (!IanaTimeZone.safeParse(ctx.catalog.timeZone).success)
    throw new AudienceError('invalidTimeZone');
}

function subjectProduction(ctx: AudienceContext) {
  if (!ctx.subject) throw new AudienceError('subjectRefOutsideRule');
  const { productionId } = ctx.subject;
  const production = ctx.catalog.productions.find((p) => p.id === productionId);
  if (!production) throw new AudienceError('unknownReference');
  return production;
}

function eligible(ensembleId: string | null, ctx: AudienceContext) {
  return ctx.catalog.productions
    .filter(
      (p): p is typeof p & { anchor: NonNullable<typeof p.anchor> } =>
        p.ensembleId === ensembleId &&
        p.state !== 'cancelled' &&
        p.anchor !== null,
    )
    .sort(
      (a, b) =>
        Temporal.Instant.compare(a.anchor.start, b.anchor.start) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

export function resolveProdRef(
  ref: ProdRef,
  ctx: AudienceContext,
): string | null {
  if (ref.kind === 'id') {
    if (!ctx.catalog.productions.some((p) => p.id === ref.id))
      throw new AudienceError('unknownReference');
    return ref.id;
  }
  if (ref.kind === 'subject' || ref.kind === 'subjectPrevious') {
    const subject = subjectProduction(ctx);
    if (ref.kind === 'subject') return subject.id;
    const list = eligible(subject.ensembleId, ctx);
    const index = list.findIndex((p) => p.id === subject.id);
    return list[index - 1]?.id ?? null;
  }
  const ensemble =
    ('ensemble' in ref ? ref.ensemble : undefined) ??
    ctx.catalog.defaultEnsembleId;
  if (ensemble === null) return null;
  if (!ctx.catalog.ensembles.some((e) => e.id === ensemble))
    throw new AudienceError('unknownReference');
  const list = eligible(ensemble, ctx);
  const first = list.findIndex(
    (p) => Temporal.Instant.compare(p.anchor.end, ctx.now) > 0,
  );
  const k = first < 0 ? list.length : first;
  const index =
    ref.kind === 'previous' ? k - ref.n : ref.kind === 'next' ? k + 1 : k;
  return list[index]?.id ?? null;
}

export function resolveSeasonRef(
  ref: SeasonRef,
  ctx: AudienceContext,
): string | null {
  if (ref.kind === 'subject') {
    const seasonId = subjectProduction(ctx).seasonId;
    if (
      seasonId !== null &&
      !ctx.catalog.seasons.some((s) => s.id === seasonId)
    )
      throw new AudienceError('unknownReference');
    return seasonId;
  }
  if (ref.kind === 'id') {
    if (!ctx.catalog.seasons.some((s) => s.id === ref.id))
      throw new AudienceError('unknownReference');
    return ref.id;
  }
  checkTimeZone(ctx);
  const today = ctx.now.toZonedDateTimeISO(ctx.catalog.timeZone).toPlainDate();
  const list = [...ctx.catalog.seasons].sort(
    (a, b) =>
      Temporal.PlainDate.compare(a.startsOn, b.startsOn) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const k = list.findLastIndex(
    (s) => Temporal.PlainDate.compare(s.startsOn, today) <= 0,
  );
  const index =
    ref.kind === 'previous' ? k - ref.n : ref.kind === 'next' ? k + 1 : k;
  return list[index]?.id ?? null;
}
