import { PRESETS, type OrgShape } from './shape.ts';

// Stable order for mixed streams. Keep these invented fixtures independent of tenant data.
export const PROFILE_KEYS = [
  'chamber',
  'children',
  'quartet',
  'oratorio',
  'professional',
  'community',
  'union',
  'chapel',
  'festival',
  'partners',
] as const;
export type ProfileKey = (typeof PROFILE_KEYS)[number];

function parts(
  parent: string,
  voices: readonly string[],
): OrgShape['sections'] {
  return [
    {
      name: parent,
      abbreviation: 'All',
      sections: voices.map((name) => ({
        name,
        abbreviation: name,
        share: 1 / voices.length,
      })),
    },
  ];
}

const base = PRESETS.reference;
const fixed = {
  sectionChangeRate: 0,
  rosterMix: { yes: 1, partial: 0, maybe: 0, no: 0 },
  rosterChangeRate: 0,
  leavesPerSeason: 0,
  cancelledEventRate: 0,
  rsvp: {
    ...base.rsvp,
    responseRate: 1,
    valueMix: { yes: 1, partial: 0, no: 0 },
  },
  reliabilityTiers: [{ share: 1, presentRate: 1 }],
  unmarkedRate: 0,
};
const treble = parts('Treble voices', ['Upper', 'Middle', 'Lower']);
const open = parts('All voices', ['High', 'Low']);

interface Profile {
  name: string;
  shape: OrgShape;
}

export const PROFILES: Record<ProfileKey, Profile> = {
  chamber: {
    name: 'Rillglass Vale Chamber Singers',
    shape: {
      ...base,
      activeMembers: 68,
      rehearsalsPerCycle: [8, 11],
      rsvp: { ...base.rsvp, responseRate: 0.88 },
    },
  },
  children: {
    name: "Larkfen Children's Chorus",
    shape: {
      ...base,
      activeMembers: 160,
      sections: treble,
      nonSingers: 18,
      linkedRate: 0.15,
      concertCycles: 3,
      returnRate: 0.65,
      rehearsal: { weekday: 3, start: '16:00', minutes: 60 },
      rsvp: { ...base.rsvp, adminShare: 1 },
    },
  },
  quartet: {
    name: 'Fourfold Ferry Quartet',
    shape: {
      ...base,
      ...fixed,
      activeMembers: 4,
      nonSingers: 1,
      admins: 1,
      linkedRate: 1,
      sections: parts('TTBB', ['Tenor', 'Lead', 'Baritone', 'Bass']),
      returnRate: 1,
      gigs: 14,
      concertCycles: 2,
      rehearsalsPerCycle: [4, 6],
      groups: { ...base.groups, boardSize: 2 },
    },
  },
  oratorio: {
    name: 'Bellmere Fen Oratorio Society',
    shape: {
      ...base,
      activeMembers: 320,
      nonSingers: 20,
      concertCycles: 2,
      gigs: 0,
      rehearsalsPerCycle: [12, 16],
      concertsPerCycle: [2, 3],
      leavesPerSeason: 12,
      groups: { ...base.groups, boardSize: 15 },
    },
  },
  professional: {
    name: 'Twelve at Saltglass',
    shape: {
      ...base,
      ...fixed,
      activeMembers: 12,
      nonSingers: 26,
      linkedRate: 1,
      sections: parts('SATB', ['Soprano', 'Alto', 'Tenor', 'Bass']),
      concertCycles: 8,
      rehearsalsPerCycle: [3, 4],
      gigs: 8,
    },
  },
  community: {
    name: 'Kettlewick Green Community Choir',
    shape: {
      ...base,
      activeMembers: 45,
      sections: open,
      returnRate: 0.5,
      concertCycles: 2,
      auditions: { ...base.auditions, acceptRate: 1 },
      linkedRate: 0.55,
      rsvp: { ...base.rsvp, responseRate: 0.35 },
      unmarkedRate: 0.18,
    },
  },
  union: {
    name: 'Morrowquay Choral Union',
    shape: {
      ...base,
      activeMembers: 110,
      admins: 4,
      standaloneEventsPerSeason: 12,
    },
  },
  chapel: {
    name: 'Thornwick Quay Chapel Choir',
    shape: {
      ...base,
      activeMembers: 24,
      concertCycles: 3,
      gigs: 0,
      rehearsalsPerCycle: [10, 13],
      rehearsal: { weekday: 4, start: '19:30', minutes: 75 },
      returnRate: 0.9,
    },
  },
  festival: {
    name: 'Tideskein Festival Chorus',
    shape: {
      ...base,
      activeMembers: 180,
      returnRate: 0.15,
      concertCycles: 1,
      rehearsalsPerCycle: [3, 3],
      concertsPerCycle: [3, 3],
      gigs: 0,
      leavesPerSeason: 0,
      rehearsal: { weekday: 6, start: '10:00', minutes: 240 },
    },
  },
  partners: {
    name: 'Bramblequay Singing Partners',
    shape: {
      ...base,
      activeMembers: 40,
      sections: open,
      nonSingers: 12,
      linkedRate: 0.4,
      concertCycles: 2,
      gigs: 0,
      standaloneEventsPerSeason: 16,
      rehearsal: { weekday: 2, start: '14:00', minutes: 60 },
      rsvp: { ...base.rsvp, adminShare: 0.85 },
    },
  },
};
