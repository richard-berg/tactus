import { Temporal } from '@tactus/clock';
import type { SharedProfileField } from '@tactus/domain';
import { FAMILY_NAMES, GIVEN_NAMES } from '../names.ts';
import type { Rng } from '../random.ts';
import {
  localToday,
  required,
  type GenerationStage,
  type StageContext,
} from './context.ts';

/** What a linked synthetic person shares with the org. */
const SHARED: SharedProfileField[] = ['name', 'email', 'phone', 'birthday'];

/** `total` split by `shares` into whole numbers (largest remainder). */
function apportion(total: number, shares: readonly number[]): number[] {
  const exact = shares.map((share) => share * total);
  const counts = exact.map(Math.floor);
  const rest = exact
    .map((value, i) => ({ i, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  const missing = total - counts.reduce((sum, n) => sum + n, 0);
  for (const { i } of rest.slice(0, missing)) counts[i] = (counts[i] ?? 0) + 1;
  return counts;
}

/**
 * Adds an OrgPerson with a synthetic profile drawn from `profiles`, and its Person if `linked`.
 * `number` keeps the org's email addresses apart.
 */
export function addPerson(
  ctx: StageContext,
  profiles: Rng,
  input: { id: string; number: number; linked: boolean; slug: string },
): void {
  const { id, number, linked, slug } = input;
  const givenName = profiles.pick(GIVEN_NAMES);
  const familyName = profiles.pick(FAMILY_NAMES);
  const profile = {
    givenName,
    familyName,
    preferredName: null,
    pronouns: null,
    bio: null,
    email:
      `${givenName}.${familyName}.${String(number)}@${slug}.example.test`.toLowerCase(),
    phone: `555-01${String(profiles.int(0, 99)).padStart(2, '0')}`,
    address: null,
    birthday: Temporal.PlainDate.from({
      year:
        ctx.profile === 'children' && number > ctx.shape.nonSingers
          ? localToday(ctx).year - profiles.int(10, 16)
          : profiles.int(1950, 2005),
      month: profiles.int(1, 12),
      day: profiles.int(1, 28),
    }),
  };
  let personId: string | null = null;
  if (linked) {
    personId = ctx.newId();
    ctx.rows.person.push({
      id: personId,
      loginEmail: null,
      emailVerified: false,
      ...profile,
      timeZone: null,
      locale: null,
      hideDeclinedEvents: false,
    });
  }
  ctx.rows.orgPerson.push({
    orgId: ctx.orgId,
    id,
    personId,
    ...profile,
    sharedFields: linked ? [...SHARED] : [],
    overriddenFields: [],
    custom: {},
  });
}

/**
 * Who exists, who sings when and in which section, and who has an account. Each season after the
 * first keeps `returnRate` of the previous one's singers, but always loses at least one, so there's
 * an alum.
 */
export const peopleStage: GenerationStage = {
  name: 'people',
  after: ['structure'],
  generate(ctx) {
    const { shape, rows, rng, handles } = ctx;
    const slug = required(rows.org[0]).slug;
    const moves = rng.fork('sections');
    const returns = rng.fork('returns');
    const links = rng.fork('links');
    const profiles = rng.fork('profiles');

    const leafShares = shape.sections.flatMap((p) => p.sections);
    const leaves = leafShares.map((leaf) =>
      required(rows.section.find((s) => s.name === leaf.name)),
    );
    const targets = apportion(
      shape.activeMembers,
      leafShares.map((leaf) => leaf.share),
    );

    // OrgPersons by plan ID, in creation order.
    const ids: string[] = [];
    const newPerson = () => {
      const id = ctx.newId();
      ids.push(id);
      return id;
    };
    const nonSingers = Array.from({ length: shape.nonSingers }, newPerson);

    const returners = Math.min(
      Math.round(shape.activeMembers * shape.returnRate),
      shape.activeMembers - 1,
    );
    const sectionOf = new Map<string, string>();
    const gone: string[] = [];
    let singers: string[] = [];
    let firstLeavers: string[] = [];
    // `rows.season` is in order: the past seasons, the current one, then the next (no singers yet).
    for (const [index, season] of rows.season.slice(0, -1).entries()) {
      const staying = new Set(
        index === 0 ? [] : returns.sample(singers, returners),
      );
      const leaving = singers.filter((id) => !staying.has(id));
      if (index === 1) firstLeavers = leaving;
      gone.push(...leaving);
      const next = singers.filter((id) => staying.has(id));
      const filled = leaves.map(() => 0);
      for (const id of next) {
        let section = required(sectionOf.get(id));
        if (leaves.length > 1 && moves.chance(shape.sectionChangeRate)) {
          section = moves.pick(leaves.filter((l) => l.id !== section)).id;
          sectionOf.set(id, section);
        }
        const at = leaves.findIndex((l) => l.id === section);
        filled[at] = (filled[at] ?? 0) + 1;
      }
      while (next.length < shape.activeMembers) {
        // The leaf furthest below its target; the first of them on a tie.
        let best = 0;
        for (let i = 1; i < leaves.length; i++) {
          const need = (j: number) => (targets[j] ?? 0) - (filled[j] ?? 0);
          if (need(i) > need(best)) best = i;
        }
        const id = newPerson();
        sectionOf.set(id, required(leaves[best]).id);
        filled[best] = (filled[best] ?? 0) + 1;
        next.push(id);
      }
      singers = next;
      for (const orgPersonId of singers) {
        ctx.memberships.push({
          seasonId: season.id,
          orgPersonId,
          sectionId: required(sectionOf.get(orgPersonId)),
        });
      }
    }

    // `unlinked` left after the first season, so holds no current role.
    handles.admin = required(nonSingers[0]);
    handles.alum = required(gone[0]);
    handles.unlinked = required(firstLeavers.at(-1));
    handles.member = links.pick(singers);
    const admins = new Set(nonSingers.slice(0, shape.admins));

    ids.forEach((id, index) => {
      const drawn = links.chance(shape.linkedRate);
      const linked =
        id !== handles.unlinked &&
        (drawn || admins.has(id) || id === handles.member);
      addPerson(ctx, profiles, { id, number: index + 1, linked, slug });
    });
  },
};
