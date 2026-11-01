// Synthetic rows for the synthetic schema: two orgs with two parents and two children each. Fixed
// UUIDv7 values; no real member data.
import type {
  syntheticChild,
  syntheticParent,
  syntheticPerson,
} from './synthetic-schema.ts';

export const ORG_A = '01920000-0000-7000-8000-00000000000a';
export const ORG_B = '01920000-0000-7000-8000-00000000000b';

const PERSON_1 = '01920000-0000-7000-8000-0000000000a1';
const PERSON_2 = '01920000-0000-7000-8000-0000000000a2';

export const syntheticRows: {
  people: (typeof syntheticPerson.$inferInsert)[];
  parents: (typeof syntheticParent.$inferInsert)[];
  children: (typeof syntheticChild.$inferInsert)[];
} = {
  people: [
    { id: PERSON_1, displayName: 'Synthetic One', email: '1@example.test' },
    { id: PERSON_2, displayName: 'Synthetic Two', email: '2@example.test' },
  ],
  parents: [
    {
      orgId: ORG_A,
      id: '01920000-0000-7000-8000-0000000001a1',
      personId: PERSON_1,
      label: 'parent A1',
    },
    {
      orgId: ORG_A,
      id: '01920000-0000-7000-8000-0000000001a2',
      personId: PERSON_2,
      label: 'parent A2',
    },
    {
      orgId: ORG_B,
      id: '01920000-0000-7000-8000-0000000001b1',
      personId: PERSON_1,
      label: 'parent B1',
    },
    {
      orgId: ORG_B,
      id: '01920000-0000-7000-8000-0000000001b2',
      personId: PERSON_2,
      label: 'parent B2',
    },
  ],
  children: [
    {
      orgId: ORG_A,
      id: '01920000-0000-7000-8000-0000000002a1',
      parentId: '01920000-0000-7000-8000-0000000001a1',
      phone: '555-0111',
      privateNote: 'synthetic note A1',
    },
    {
      orgId: ORG_A,
      id: '01920000-0000-7000-8000-0000000002a2',
      parentId: '01920000-0000-7000-8000-0000000001a2',
      phone: '555-0112',
      privateNote: 'synthetic note A2',
    },
    {
      orgId: ORG_B,
      id: '01920000-0000-7000-8000-0000000002b1',
      parentId: '01920000-0000-7000-8000-0000000001b1',
      phone: '555-0121',
      privateNote: 'synthetic note B1',
    },
    {
      orgId: ORG_B,
      id: '01920000-0000-7000-8000-0000000002b2',
      parentId: '01920000-0000-7000-8000-0000000001b2',
      phone: '555-0122',
      privateNote: 'synthetic note B2',
    },
  ],
};
