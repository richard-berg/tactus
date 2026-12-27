import { Temporal } from '@tactus/clock';
import { localToday, type GenerationStage } from './context.ts';

/** One per parent section, repeating. */
const COLORS = ['#b03a5b', '#8e5bb5', '#2f7ea8', '#3d8b5f'];

/** The ensemble, its sections, and the past, current, and next seasons, in that order. */
export const structureStage: GenerationStage = {
  name: 'structure',
  after: ['org'],
  generate(ctx) {
    const { orgId, shape, rows } = ctx;
    const ensembleId = ctx.newId();
    rows.ensemble.push({
      orgId,
      id: ensembleId,
      name: 'Chorus',
      isDefault: true,
    });
    shape.sections.forEach((parent, p) => {
      const color = COLORS[p % COLORS.length] ?? '#444444';
      const parentId = ctx.newId();
      const section = (
        id: string,
        name: string,
        abbreviation: string,
        sortOrder: number,
        parentSectionId: string | null,
      ) => ({
        orgId,
        id,
        ensembleId,
        name,
        abbreviation,
        color,
        sortOrder,
        parentSectionId,
        retiredAt: null,
      });
      rows.section.push(
        section(parentId, parent.name, parent.abbreviation, p + 1, null),
        ...parent.sections.map((leaf, i) =>
          section(ctx.newId(), leaf.name, leaf.abbreviation, i + 1, parentId),
        ),
      );
    });

    if (ctx.profile === 'union' || ctx.profile === 'children') {
      const id = ctx.newId();
      rows.ensemble.push({
        orgId,
        id,
        name: ctx.profile === 'union' ? 'Chamber Ensemble' : 'Treble Ensemble',
        isDefault: false,
      });
      rows.section.push({
        orgId,
        id: ctx.newId(),
        ensembleId: id,
        name: 'Combined voices',
        abbreviation: 'CV',
        color: '#287375',
        sortOrder: 1,
        parentSectionId: null,
        retiredAt: null,
      });
    }

    const today = localToday(ctx);
    const month = shape.seasonStartMonth;
    const currentYear = today.month >= month ? today.year : today.year - 1;
    for (let offset = -shape.pastSeasons; offset <= 1; offset++) {
      const year = currentYear + offset;
      const startsOn = Temporal.PlainDate.from({ year, month, day: 1 });
      const id = ctx.newId();
      rows.season.push({
        orgId,
        id,
        name:
          month === 1
            ? String(year)
            : `${String(year)}-${String((year + 1) % 100).padStart(2, '0')}`,
        startsOn,
        endsOn: startsOn.add({ years: 1 }).subtract({ days: 1 }),
      });
      if (offset === 0) ctx.handles.currentSeason = id;
      if (offset === 1) ctx.handles.nextSeason = id;
    }
  },
};
