import { ChoirGeniusAccount } from '@tactus/domain';
import { canary } from '@tactus/observability/testing';
import { expect, test } from 'vitest';
import { ImportError } from '../../framework/import-error.ts';
import {
  buildCatalogRecords,
  parseAccountPage,
  parseCatalog,
  parseProfile,
  parseVocabularyIndex,
  withProfile,
} from './parser.ts';

function row() {
  return {
    uid: '910001',
    DT_RowId: '910001',
    whole_name: '  Cafe\u0301 Example  ',
    first_name: ' Cafe\u0301 ',
    last_name: 'Example',
    nickname: '  ',
    pronouns: null,
    primary_email: 'Primary@Example.test',
    status: { value: '1', label: 'Active' },
    voice_part: 'Example High',
    roles: [{ value: 920001, label: 'Example Member' }],
    subgroup: [{ value: 930001, label: 'Example Group' }],
    label: [
      { value: 940001, label: 'Example Tag' },
      { value: 940002, label: 'Example Team' },
    ],
  };
}

function page(
  data: readonly unknown[],
  recordsFiltered = String(data.length),
  recordsTotal = recordsFiltered,
): string {
  return `\n${JSON.stringify({
    draw: 1,
    data,
    recordsTotal,
    recordsFiltered,
  })}`;
}

function firstAccount() {
  const account = parseAccountPage(page([row()])).accounts[0];
  if (account === undefined) throw new Error('Missing synthetic account');
  return account;
}

function failure(run: () => unknown): ImportError {
  try {
    run();
  } catch (error) {
    if (error instanceof ImportError) return error;
    throw new Error('Expected sanitized import error', { cause: error });
  }

  throw new Error('Expected response rejection');
}

function field(label: string, items: string): string {
  return `
    <div class="field">
      <div class="field-label"> ${label} </div>
      <div class="field-items">${items}</div>
    </div>`;
}

function item(content: string): string {
  return `<div class="field-item">${content}</div>`;
}

function term(id: string, name: string): string {
  return `
    <tr>
      <td><a href="/labels/friendly-alias">${name}</a></td>
      <td><select><option selected>0</option></select></td>
      <td>
        <a href="/taxonomy/term/${id}/edit?destination=settings/vocabs/label">
          edit
        </a>
      </td>
    </tr>`;
}

function catalog(rows: string): string {
  return `
    <table>
      <thead>
        <tr><th>Name</th><th>Weight</th><th>Operations</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

test('account page parses leading whitespace and decimal counts', () => {
  const result = parseAccountPage(page([row()], '1234', '1234'));

  expect(result.draw).toBe(1);
  expect(result.recordsFiltered).toBe(1234);
  expect(result.recordsTotal).toBe(1234);
  expect(result.accounts).toHaveLength(1);
});

test('account projection keeps structured fields and omits blank cells', () => {
  const account = firstAccount();

  expect(account.record).toStrictEqual({
    accountId: '910001',
    displayName: 'Café Example',
    givenName: 'Café',
    familyName: 'Example',
    emails: ['Primary@Example.test'],
    phones: [],
    voicePart: 'Example High',
    roles: ['Example Member'],
    labels: ['Example Tag', 'Example Team'],
    subgroups: ['Example Group'],
    status: 'Active',
  });

  expect(account.labels).toEqual([
    { id: '940001', name: 'Example Tag' },
    { id: '940002', name: 'Example Team' },
  ]);

  // SnapshotWriter requires lossless JSON and schema round trips.
  expect(JSON.parse(JSON.stringify(account.record))).toStrictEqual(
    account.record,
  );

  expect(ChoirGeniusAccount.parse(account.record)).toStrictEqual(
    account.record,
  );
});

test('primary and mailto addresses keep their source spelling for profile validation', () => {
  const [account] = parseAccountPage(
    page([{ ...row(), primary_email: ' \u212Aate@example.test ' }]),
  ).accounts;
  if (!account) throw new Error('Missing synthetic account');
  const profile = parseProfile(
    field(
      'Contact:',
      item('<a href="mailto:\u212Aim@example.test">Other</a>') +
        item('<a href="mailto:Kate@example.test">Alternate</a>'),
    ),
  );
  expect(withProfile(account.record, profile)).toMatchObject({
    displayName: 'Café Example',
    emails: [
      '\u212Aate@example.test',
      '\u212Aim@example.test',
      'Kate@example.test',
    ],
  });
});

test('blocked and roleless accounts survive empty placeholder pairs', () => {
  const result = parseAccountPage(
    page([
      {
        ...row(),
        status: { value: '0', label: 'Blocked' },
        roles: [{ value: '', label: '' }],
        subgroup: [],
        label: [],
        voice_part: null,
        primary_email: '',
        member_type: 'alumnus',
      },
    ]),
  );

  expect(result.accounts).toHaveLength(1);
  expect(result.accounts[0]?.record).toMatchObject({
    status: 'Blocked',
    roles: [],
    labels: [],
    subgroups: [],
    emails: [],
  });
  expect(result.accounts[0]?.record).not.toHaveProperty('voicePart');
});

test('accounts with colliding display names retain distinct source IDs', () => {
  const result = parseAccountPage(page([row(), { ...row(), uid: '910002' }]));

  expect(result.accounts.map((account) => account.record.accountId)).toEqual([
    '910001',
    '910002',
  ]);
});

test('opaque extras, parallel strings and bulk-only fields are excluded', () => {
  const secret = canary('secret');

  const result = parseAccountPage(
    page([
      {
        ...row(),
        data: secret,
        bio: secret,
        medical: secret,
        emergency_contact: secret,
        formatted_name: secret,
        role_machine: secret,
        labels: secret,
        personal_mail: [secret],
        work_mail: [secret],
        mobile_phone: [secret],
        birthday: secret,
        street: secret,
      },
    ]),
  );

  expect(JSON.stringify(result)).not.toContain(secret);
  expect(result.accounts[0]?.record.emails).toEqual(['Primary@Example.test']);
});

test('malformed rows and counts raise unexpected_response', () => {
  const bodies = [
    'not JSON',
    '{}',
    page([{ ...row(), uid: 910001 }]),
    page([{ ...row(), uid: '' }]),
    page([{ ...row(), whole_name: ' ' }]),
    page([{ ...row(), roles: [{ value: '', label: 'Member' }] }]),
    page([{ ...row(), roles: [{ value: '920001', label: 'Member' }] }]),
    page([{ ...row(), label: [{ value: -1, label: 'Tag' }] }]),
    page([row()], '1.5'),
    page([row()], '1e3'),
    page([row()], '-1'),
    page([row()], '9007199254740992'),
    page([row()], '2', '1'),
    page([row()], '1', '2'),
    page([], '0', '100'),
    page([row()], '0'),
    page([], '10'),
    page([row(), row()]),
    page(
      Array.from({ length: 101 }, (_, index) => ({
        ...row(),
        uid: String(index + 1),
      })),
    ),
  ];

  for (const body of bodies) {
    expect(failure(() => parseAccountPage(body))).toMatchObject({
      code: 'unexpected_response',
      retryable: false,
    });
  }

  expect(parseAccountPage(page([])).accounts).toEqual([]);
});

test('response bound counts UTF-8 bytes', () => {
  const body = 'é'.repeat(4 * 1024 * 1024 + 1);

  expect(failure(() => parseAccountPage(body))).toMatchObject({
    code: 'too_large',
  });
});

test('invariant NEW-51b-1 excludes source values from parser errors', () => {
  const secret = canary('secret');

  for (const run of [
    () => parseAccountPage(secret),
    () => parseAccountPage(page([{ ...row(), uid: secret }])),
    () => parseAccountPage(page([{ ...row(), whole_name: { secret } }])),
    () => parseProfile(field('Birthday:', item(secret))),
    () => parseCatalog('label', catalog(term(secret, 'Example'))),
  ]) {
    const error = failure(run);

    expect(error.code).toBe('unexpected_response');
    expect(error.message).not.toContain(secret);
    expect(error.stack).not.toContain(secret);
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(error.cause).toBeUndefined();
  }
});

test('profile reads scoped phone, address and complete birthday fields', () => {
  const secret = canary('secret');

  const profile = parseProfile(
    field(
      'Contact:',
      item(
        '<i class="fa fa-phone-square"></i><em>+1 202 555 0100</em> (Mobile)',
      ) +
        item('<i class="fa-phone-square"></i>202-555-0101 - Home') +
        item('<a href="mailto:Second@example.test">Email</a>') +
        item('<a href="https://social.example.test/">Social</a>'),
    ) +
      field(
        'Address:',
        item(`
          <div class="adr">
            <span class="street-address">10 Example Road<br>Unit 2</span>
            <span class="locality">Example City</span>
            <span class="region">EX</span>
            <span class="postal-code">00000</span>
            <span class="country-name">Example Country</span>
          </div>`),
      ) +
      field('Birthday:', item('2000-02-29')) +
      field('Medical:', item(`<i class="fa-phone-square"></i>${secret}`)) +
      field(
        'Emergency:',
        item(
          `<span class="adr"><span class="locality">${secret}</span></span>`,
        ),
      ),
  );

  expect(profile).toStrictEqual({
    phones: ['+1 202 555 0100', '202-555-0101'],
    emails: ['Second@example.test'],
    address: {
      lines: ['10 Example Road', 'Unit 2'],
      locality: 'Example City',
      region: 'EX',
      postalCode: '00000',
      country: 'Example Country',
    },
    birthday: '2000-02-29',
    incompleteBirthday: false,
  });

  const record = withProfile(firstAccount().record, profile);

  expect(record.emails).toEqual([
    'Primary@Example.test',
    'Second@example.test',
  ]);
  expect(record).not.toHaveProperty('incompleteBirthday');
  expect(JSON.stringify(record)).not.toContain(secret);
  expect(ChoirGeniusAccount.parse(record)).toStrictEqual(record);
});

test.each(['February 29', '29 February', '02-29', '02/29'])(
  'month/day birthday %s is omitted and flagged without inventing a year',
  (birthday) => {
    const profile = parseProfile(field('Birthday:', item(birthday)));

    expect(profile.incompleteBirthday).toBe(true);
    expect(profile).not.toHaveProperty('birthday');
    expect(withProfile(firstAccount().record, profile)).not.toHaveProperty(
      'birthday',
    );
  },
);

test('unexpected profile layouts and invalid full dates fail closed', () => {
  for (const body of [
    '<div>Access denied</div>',
    '<form id="user-login"></form>',
    '<div class="field"><div class="field-label">Contact:</div></div>',
    field('Birthday:', item('2023-02-29')),
  ]) {
    expect(failure(() => parseProfile(body)).code).toBe('unexpected_response');
  }
});

test('profile ignores executable markup and unrelated contact entries', () => {
  const secret = canary('secret');

  const profile = parseProfile(
    field(
      'Contact:',
      item(`<script>${secret}</script><a href="/social">${secret}</a>`) +
        item('<i class="fa-phone-square"></i><strong>2025550100</strong>'),
    ),
  );

  expect(profile.phones).toEqual(['2025550100']);
  expect(profile.emails).toEqual([]);
  expect(JSON.stringify(profile)).not.toContain(secret);
});

test('vocabulary discovery retains only account catalog paths', () => {
  const names = ['label', 'subgroup', 'voice_part', 'event_type', 'pronouns'];

  const body = `
    <table>
      <thead>
        <tr><th>Name</th><th>Description</th><th>Actions</th></tr>
      </thead>
      <tbody>
        ${names
          .map(
            (name) => `
          <tr>
            <td>Example ${name}</td>
            <td>Example description</td>
            <td><a href="/settings/vocabs/${name}">manage terms</a></td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table>`;

  expect(parseVocabularyIndex(body, 5)).toEqual([
    'label',
    'subgroup',
    'voice_part',
  ]);

  expect(failure(() => parseVocabularyIndex(body, 6)).code).toBe(
    'unexpected_response',
  );
});

test('catalog identity uses edit links and preserves source order', () => {
  const terms = parseCatalog(
    'label',
    catalog(
      term('940001', 'Example (North) (old_key)') +
        term('940002', 'Example Team (123)') +
        term('940003', 'Example (Unused) (example_old)') +
        term('940004', 'Unrecognized display form'),
    ),
  );

  expect(terms).toStrictEqual([
    { id: '940001', name: 'Example (North)', machineKey: 'old_key' },
    { id: '940002', name: 'Example Team', machineKey: '123' },
    { id: '940003', name: 'Example (Unused)', machineKey: 'example_old' },
    { id: '940004', name: 'Unrecognized display form' },
  ]);
});

test('voice catalog reads reordered headers and explicit metadata', () => {
  const body = `
    <table>
      <thead>
        <tr>
          <th>Operations</th>
          <th>Abbreviation</th>
          <th>Name</th>
          <th>Color</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><a href="/taxonomy/term/970001/edit?destination=example">edit</a></td>
          <td><input type="text" value="EH"></td>
          <td><a href="/taxonomy/term/970001">Example High (example_high)</a></td>
          <td><input type="text" value="rgb(1, 2, 3)"></td>
        </tr>
      </tbody>
    </table>`;

  expect(parseCatalog('voice_part', body)).toStrictEqual([
    {
      id: '970001',
      name: 'Example High',
      machineKey: 'example_high',
      abbreviation: 'EH',
      color: 'rgb(1, 2, 3)',
    },
  ]);
});

test('explicit empty catalog is distinct from unexpected HTML', () => {
  expect(
    parseCatalog(
      'label',
      catalog('<tr><td colspan="3">No terms available. Add term.</td></tr>'),
    ),
  ).toEqual([]);

  for (const body of [
    '<form id="user-login"></form>',
    '<div>Access denied</div>',
    catalog(''),
    catalog('<tr><td>Example</td><td>0</td><td></td></tr>'),
    catalog(term('bad', 'Example')),
    catalog(term('12', 'First') + term('012', 'Second')),
    catalog(term('1', 'First')) + '<a rel="next">Next</a>',
    catalog(term('1', 'First')) + '<a rel="nofollow NeXt">More</a>',
  ]) {
    expect(failure(() => parseCatalog('label', body)).code).toBe(
      'unexpected_response',
    );
  }
});

test('catalog counts use IDs, retain unused terms and count each account once', () => {
  const account = parseAccountPage(
    page([
      {
        ...row(),
        label: [
          { value: 940001, label: 'Shared' },
          { value: '0940001', label: 'Shared' },
        ],
      },
    ]),
  ).accounts;

  const result = buildCatalogRecords(
    {
      label: [
        { id: '940001', name: 'Shared' },
        { id: '940002', name: 'Shared' },
        { id: '940003', name: 'Unused' },
      ],
      subgroup: [{ id: '930001', name: 'Example Group' }],
      voice_part: [{ id: '970001', name: 'Example High' }],
    },
    account,
  );

  expect(result.issues).toEqual([]);

  expect(result.entries).toStrictEqual([
    {
      kind: 'choirgenius.label',
      externalId: '940001',
      record: { externalId: '940001', name: 'Shared', accountCount: 1 },
    },
    {
      kind: 'choirgenius.label',
      externalId: '940002',
      record: { externalId: '940002', name: 'Shared', accountCount: 0 },
    },
    {
      kind: 'choirgenius.label',
      externalId: '940003',
      record: { externalId: '940003', name: 'Unused', accountCount: 0 },
    },
    {
      kind: 'choirgenius.subgroup',
      externalId: '930001',
      record: { externalId: '930001', name: 'Example Group', accountCount: 1 },
    },
    {
      kind: 'choirgenius.voice_part',
      externalId: '970001',
      record: { externalId: '970001', name: 'Example High', accountCount: 1 },
    },
    {
      kind: 'choirgenius.role',
      externalId: '920001',
      record: { externalId: '920001', name: 'Example Member', accountCount: 1 },
    },
  ]);
});

test('ambiguous voice parts are flagged without guessing an assignment', () => {
  const result = buildCatalogRecords(
    {
      label: parseCatalog(
        'label',
        catalog(
          term('940001', 'Example Tag (example_tag)') +
            term('940002', 'Example Team (example_team)'),
        ),
      ),
      subgroup: [{ id: '930001', name: 'Example Group' }],
      voice_part: [
        { id: '970001', name: 'Example High' },
        { id: '970002', name: 'Example High' },
      ],
    },
    [firstAccount()],
  );

  expect(result.issues).toEqual([
    { accountIndex: 0, field: 'voicePart', reason: 'ambiguous' },
  ]);

  expect(
    result.entries
      .filter((entry) => entry.kind === 'choirgenius.voice_part')
      .map((entry) => entry.record.accountCount),
  ).toEqual([0, 0]);
});

test('unresolved catalog references produce value-free review issues', () => {
  const result = buildCatalogRecords(
    {
      label: [{ id: '940001', name: 'Changed name' }],
      subgroup: [],
      voice_part: [],
    },
    [firstAccount()],
  );

  expect(result.issues).toEqual([
    { accountIndex: 0, field: 'labels', reason: 'conflicting_name' },
    { accountIndex: 0, field: 'labels', reason: 'unknown_id' },
    { accountIndex: 0, field: 'subgroups', reason: 'unknown_id' },
    { accountIndex: 0, field: 'voicePart', reason: 'unmatched' },
  ]);
});

test('does not descend into emergency fields looking for contact or birthday data', () => {
  const nested = field(
    'Emergency:',
    item(
      field('Contact:', item('sensitive@example.test')) +
        field('Birthday:', item('1990-10-01')),
    ),
  );
  const profile = parseProfile(nested + field('Birthday:', item('2001-03-04')));
  expect(profile.emails).toEqual([]);
  expect(profile.birthday).toBe('2001-03-04');
});
