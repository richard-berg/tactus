import { truncateInstant } from '@tactus/db';
import type { GenerationStage } from './context.ts';

const hex = (n: number, length: number) =>
  n.toString(16).padStart(8, '0').slice(0, length);

export const orgStage: GenerationStage = {
  name: 'org',
  after: [],
  generate(ctx) {
    // Both are drawn even when an option replaces them, so the stream doesn't shift.
    const slug = `synthetic-${hex(ctx.rng.next(), 8)}`;
    const name = `Synthetic Chorale ${hex(ctx.rng.next(), 4)}`;
    ctx.rows.org.push({
      id: ctx.orgId,
      slug: ctx.slug ?? slug,
      name: ctx.name ?? name,
      homeRegion: 'us',
      timeZone: ctx.shape.timeZone,
      locale: ctx.shape.locale,
      status: ctx.status,
      wentLiveAt: ctx.status === 'live' ? truncateInstant(ctx.anchor) : null,
    });
  },
};
