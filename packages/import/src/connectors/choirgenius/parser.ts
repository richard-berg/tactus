import {
  ChoirGeniusAccount,
  ChoirGeniusAddress,
  ChoirGeniusCatalogRecord,
  IsoDate,
  type ChoirGeniusRecordKind,
} from '@tactus/domain';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { z } from 'zod';
import { ImportError } from '../../framework/import-error.ts';

type Element = DefaultTreeAdapterMap['element'];
type Parent = DefaultTreeAdapterMap['parentNode'];
type Child = DefaultTreeAdapterMap['childNode'];

export type Vocabulary = 'label' | 'subgroup' | 'voice_part';
type CatalogKind =
  | 'choirgenius.label'
  | 'choirgenius.subgroup'
  | 'choirgenius.voice_part'
  | 'choirgenius.role';

const ACCOUNT = 'choirgenius.account';

const catalogKinds: Record<Vocabulary, CatalogKind> = {
  label: 'choirgenius.label',
  subgroup: 'choirgenius.subgroup',
  voice_part: 'choirgenius.voice_part',
};

const MAX_PAGE_BYTES = 8 * 1024 * 1024;

function invalid(kind: ChoirGeniusRecordKind, path: string): never {
  // Callers supply fixed field names or paths from fixed-shape schemas.
  // Never attach the original exception, input, issue message or HTML.
  throw Object.assign(new ImportError('unexpected_response'), {
    kind,
    path,
  });
}

function checked<T>(
  schema: z.ZodType<T>,
  value: unknown,
  kind: ChoirGeniusRecordKind,
  fallback: string,
): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    const path = result.error.issues[0]?.path
      .filter(
        (part): part is string | number =>
          typeof part === 'string' || typeof part === 'number',
      )
      .join('.');

    invalid(kind, path || fallback);
  }

  return result.data;
}

function bounded(body: string): void {
  if (Buffer.byteLength(body, 'utf8') > MAX_PAGE_BYTES) {
    throw new ImportError('too_large');
  }
}

function clean(value: string): string {
  return value.trim().normalize('NFC');
}

function optional(value: string | null | undefined): string | undefined {
  return value == null ? undefined : clean(value) || undefined;
}

function decimalId(value: string): string {
  return value.replace(/^0+(?=[0-9])/, '');
}

// Wire schemas deliberately strip unknown properties. Snapshot schemas
// independently reject undeclared properties.

const requiredText = z.string().trim().normalize('NFC').min(1);
const optionalText = z.string().nullish().transform(optional);

const decimal = z.string().regex(/^[0-9]+$/);

const count = decimal.transform(Number).pipe(z.int().nonnegative());

const numericId = z.int().nonnegative().transform(String);

const termId = z.union([numericId, decimal.max(512).transform(decimalId)]);

const placeholder = z
  .object({
    value: z.literal(''),
    label: z.literal(''),
  })
  .transform(() => null);

export interface Assignment {
  id: string;
  name: string;
}

function assignments(id: z.ZodType<string>) {
  const populated = z
    .object({
      value: id,
      label: requiredText,
    })
    .transform(({ value, label }): Assignment => ({
      id: value,
      name: label,
    }));

  return z
    .array(z.union([placeholder, populated]))
    .transform((entries) =>
      entries.filter((entry): entry is Assignment => entry !== null),
    );
}

const accountRow = z.object({
  uid: decimal.max(512),
  whole_name: requiredText,
  first_name: optionalText,
  last_name: optionalText,
  nickname: optionalText,
  pronouns: optionalText,
  primary_email: z.string().trim().nullish(),
  voice_part: optionalText,
  status: z
    .object({
      value: z.string(),
      label: optionalText,
    })
    .nullish(),
  roles: assignments(numericId),
  label: assignments(termId),
  subgroup: assignments(termId),
});

const accountPage = z.object({
  draw: z.int().nonnegative(),
  recordsTotal: count,
  recordsFiltered: count,
  data: z.array(accountRow).max(100),
});

export interface ParsedAccount {
  record: ChoirGeniusAccount;
  roles: Assignment[];
  labels: Assignment[];
  subgroups: Assignment[];
}

export interface AccountPage {
  draw: number;
  recordsTotal: number;
  recordsFiltered: number;
  accounts: ParsedAccount[];
}

function projectAccount(row: z.output<typeof accountRow>): ParsedAccount {
  const status = row.status?.label;

  const record = checked(
    ChoirGeniusAccount,
    {
      accountId: row.uid,
      displayName: row.whole_name,
      ...(row.first_name ? { givenName: row.first_name } : {}),
      ...(row.last_name ? { familyName: row.last_name } : {}),
      ...(row.nickname ? { nickname: row.nickname } : {}),
      ...(row.pronouns ? { pronouns: row.pronouns } : {}),
      emails: row.primary_email ? [row.primary_email] : [],
      phones: [],
      ...(row.voice_part ? { voicePart: row.voice_part } : {}),
      roles: row.roles.map((entry) => entry.name),
      labels: row.label.map((entry) => entry.name),
      subgroups: row.subgroup.map((entry) => entry.name),
      ...(status ? { status } : {}),
    },
    ACCOUNT,
    'data',
  );

  return {
    record,
    roles: row.roles,
    labels: row.label,
    subgroups: row.subgroup,
  };
}

export function parseAccountPage(
  body: string,
  previousTotal?: number,
): AccountPage {
  bounded(body);

  let value: unknown;

  try {
    value = JSON.parse(body);
  } catch {
    invalid(ACCOUNT, 'body');
  }

  const page = checked(accountPage, value, ACCOUNT, 'body');

  if (page.recordsFiltered !== page.recordsTotal) {
    invalid(ACCOUNT, 'recordsFiltered');
  }

  if (page.data.length > page.recordsFiltered) {
    invalid(ACCOUNT, 'data');
  }

  // A new total is handled by the scanner before testing for a premature empty page.
  if (
    (previousTotal === undefined || previousTotal === page.recordsFiltered) &&
    page.recordsFiltered > 0 &&
    page.data.length === 0
  ) {
    invalid(ACCOUNT, 'data');
  }

  const ids = new Set<string>();

  const accounts = page.data.map((row) => {
    if (ids.has(row.uid)) invalid(ACCOUNT, 'data.uid');
    ids.add(row.uid);
    return projectAccount(row);
  });

  return {
    draw: page.draw,
    recordsTotal: page.recordsTotal,
    recordsFiltered: page.recordsFiltered,
    accounts,
  };
}

// The scan owner checks duplicates across pages, changing totals,
// the current offset, restart allowance and the 200-page bound.

function html(body: string, kind: ChoirGeniusRecordKind): Parent {
  bounded(body);

  try {
    return parseFragment(body);
  } catch {
    invalid(kind, 'html');
  }
}

function attr(element: Element, name: string): string | undefined {
  return element.attrs.find((attribute) => attribute.name === name)?.value;
}

function hasClass(element: Element, name: string): boolean {
  return attr(element, 'class')?.split(/\s+/u).includes(name) ?? false;
}

function isElement(node: Child): node is Element {
  return 'tagName' in node;
}

function children(parent: Parent): Element[] {
  return parent.childNodes.filter(isElement);
}

// Iterative traversal avoids recursion on deeply nested source markup.
// A field boundary prevents nested unrelated profile fields from
// contributing text to an allowlisted field.
function* walk(
  parent: Parent,
  stopAtFields: boolean | 'outer' = false,
): Generator<Child> {
  const stack: Child[] = [...parent.childNodes].reverse();

  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) break;

    if (isElement(node)) {
      if (
        node.tagName === 'script' ||
        node.tagName === 'style' ||
        node.tagName === 'template' ||
        node.tagName === 'noscript'
      ) {
        continue;
      }

      if (stopAtFields && hasClass(node, 'field')) {
        if (stopAtFields === 'outer') yield node;
        continue;
      }

      yield node;

      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        const child = node.childNodes[index];
        if (child !== undefined) stack.push(child);
      }
    } else {
      yield node;
    }
  }
}

function elements(
  parent: Parent,
  match: (element: Element) => boolean,
  stopAtFields = false,
): Element[] {
  const result: Element[] = [];

  for (const node of walk(parent, stopAtFields)) {
    if (isElement(node) && match(node)) result.push(node);
  }

  return result;
}

function byClass(parent: Parent, name: string): Element[] {
  return elements(parent, (element) => hasClass(element, name), true);
}

function text(parent: Parent): string {
  const parts: string[] = [];

  for (const node of walk(parent, true)) {
    if ('value' in node) parts.push(node.value);
    else if (isElement(node) && node.tagName === 'br') parts.push('\n');
  }

  return clean(parts.join(''));
}

function single<T>(
  values: readonly T[],
  kind: ChoirGeniusRecordKind,
  path: string,
): T {
  const first = values[0];
  if (values.length !== 1 || first === undefined) invalid(kind, path);
  return first;
}

function component(parent: Parent, name: string): string | undefined {
  const matches = byClass(parent, name);
  if (matches.length === 0) return undefined;

  return optional(text(single(matches, ACCOUNT, 'address')));
}

function parseAddress(element: Element): ChoirGeniusAddress | undefined {
  const lines = byClass(element, 'street-address')
    .flatMap((street) => text(street).split(/\r?\n/u))
    .map(clean)
    .filter((line) => line.length > 0);

  const locality = component(element, 'locality');
  const region = component(element, 'region');
  const postalCode = component(element, 'postal-code');
  const country = component(element, 'country-name');

  if (lines.length === 0 && !locality && !region && !postalCode && !country) {
    return undefined;
  }

  return checked(
    ChoirGeniusAddress,
    {
      lines,
      ...(locality ? { locality } : {}),
      ...(region ? { region } : {}),
      ...(postalCode ? { postalCode } : {}),
      ...(country ? { country } : {}),
    },
    ACCOUNT,
    'address',
  );
}

export interface ParsedProfile {
  phones: string[];
  emails: string[];
  address?: ChoirGeniusAddress;
  birthday?: string;
  incompleteBirthday: boolean;
}

// Only import explicitly identified profile values.
//   - trailing phone subtypes use parentheses or a spaced separator
//   - visible additional addresses use literal mailto links
//   - full birthdays use ISO dates
// Obfuscated email markup is never decoded or copied.
function parseContact(item: Element, phones: string[], emails: string[]): void {
  if (byClass(item, 'fa-phone-square').length > 0) {
    const number = clean(
      text(item)
        .replace(/\s+\([^()0-9]+\)\s*$/u, '')
        .replace(/\s+[-–—]\s+\p{L}[\p{L} ]*$/u, ''),
    );

    if (number.length === 0) return;

    if (!/^\+?[\d(][\d ()./-]*(?:\s*(?:ext\.?|x)\s*\d+)?$/iu.test(number)) {
      invalid(ACCOUNT, 'phones');
    }

    phones.push(number);
    return;
  }

  const links = elements(item, (element) => element.tagName === 'a', true);

  for (const link of links) {
    const href = attr(link, 'href');
    if (href === undefined) continue;

    const match = /^mailto:([^@?\s,;]+@[^@?\s,;]+)$/iu.exec(href);
    const address = match?.[1];

    if (address !== undefined) emails.push(address);
  }
}

export function parseProfile(body: string): ParsedProfile {
  const root = html(body, ACCOUNT);

  const fields = [...walk(root, 'outer')].filter(
    (node): node is Element => isElement(node) && hasClass(node, 'field'),
  );

  if (fields.length === 0) invalid(ACCOUNT, 'profile');

  const phones: string[] = [];
  const emails: string[] = [];

  let address: ChoirGeniusAddress | undefined;
  let birthday: string | undefined;
  let incompleteBirthday = false;
  let recognized = false;

  for (const field of fields) {
    const labels = byClass(field, 'field-label');

    if (labels.length === 0) continue;

    const label = text(single(labels, ACCOUNT, 'profile.label'));

    if (label !== 'Contact:' && label !== 'Address:' && label !== 'Birthday:') {
      continue;
    }

    recognized = true;

    const container = single(
      byClass(field, 'field-items'),
      ACCOUNT,
      'profile.items',
    );

    const items = byClass(container, 'field-item');
    if (!items.length && text(container)) invalid(ACCOUNT, 'profile.items');
    for (const item of items) {
      if (label === 'Contact:') {
        parseContact(item, phones, emails);
        continue;
      }

      if (label === 'Address:') {
        const blocks = byClass(item, 'adr');

        if (blocks.length === 0 && text(item).length === 0) continue;

        const parsed = parseAddress(single(blocks, ACCOUNT, 'address'));

        if (parsed !== undefined) {
          if (address !== undefined) invalid(ACCOUNT, 'address');
          address = parsed;
        }

        continue;
      }

      const value = text(item);
      if (value.length === 0) continue;

      if (birthday !== undefined || incompleteBirthday) {
        invalid(ACCOUNT, 'birthday');
      }

      if (
        /^(?:\d{1,2}[-/]\d{1,2}|[A-Za-z]+ \d{1,2}|\d{1,2} [A-Za-z]+)$/u.test(
          value,
        )
      ) {
        incompleteBirthday = true;
        continue;
      }

      birthday = checked(IsoDate, value, ACCOUNT, 'birthday');
    }
  }

  if (!recognized) invalid(ACCOUNT, 'profile');

  return {
    phones,
    emails,
    ...(address ? { address } : {}),
    ...(birthday ? { birthday } : {}),
    incompleteBirthday,
  };
}

export function withProfile(
  account: ChoirGeniusAccount,
  profile: ParsedProfile,
): ChoirGeniusAccount {
  return checked(
    ChoirGeniusAccount,
    {
      ...account,
      emails: [...new Set([...account.emails, ...profile.emails])],
      phones: [...profile.phones],
      ...(profile.address ? { address: profile.address } : {}),
      ...(profile.birthday ? { birthday: profile.birthday } : {}),
    },
    ACCOUNT,
    'profile',
  );
}

export type Report = 'attendance' | 'forecast';

export function parseReportForm(body: string, report: Report) {
  const kind = 'choirgenius.event_type';
  const formId =
    report === 'attendance'
      ? 'g4event_attendance_grid_report_filter'
      : 'g4event_attendance_grid_forecast_report_filter';
  const form = single(
    elements(
      html(body, kind),
      (node) =>
        node.tagName === 'form' &&
        attr(node, 'id') === formId.replaceAll('_', '-'),
    ),
    kind,
    'filter',
  );
  const hidden = new URLSearchParams();
  for (const key of ['form_build_id', 'form_token', 'form_id']) {
    const input = single(
      elements(
        form,
        (node) =>
          node.tagName === 'input' &&
          attr(node, 'type') === 'hidden' &&
          attr(node, 'name') === key,
      ),
      kind,
      key,
    );
    const value = attr(input, 'value');
    if (!value || (key === 'form_id' && value !== formId)) invalid(kind, key);
    hidden.set(key, value);
  }
  function options(name: string) {
    const select = single(
      elements(
        form,
        (node) => node.tagName === 'select' && attr(node, 'name') === name,
      ),
      kind,
      name,
    );
    return elements(select, (node) => node.tagName === 'option');
  }
  if (
    !options('sets[]').some(
      (node) => attr(node, 'value') === 'g4account::public::public',
    )
  )
    invalid(kind, 'sets');
  const types = new Map<string, string>();
  for (const option of options('event_type[]')) {
    const id = attr(option, 'value');
    const name = text(option);
    if (!id || !/^\d{1,512}$/u.test(id) || !name || types.has(id))
      invalid(kind, 'options');
    types.set(id, name);
  }
  if (!types.size) invalid(kind, 'options');
  return { hidden, types };
}

export interface CatalogTerm {
  id: string;
  name: string;
  machineKey?: string;
  abbreviation?: string;
  color?: string;
}

interface Table {
  headers: string[];
  rows: Element[][];
}

function table(
  body: string,
  kind: ChoirGeniusRecordKind,
  required: readonly string[],
): Table {
  const root = html(body, kind);

  // The synthetic fixtures contain complete, single-page tables.
  // Reject pagination indicators instead of returning a partial catalog.
  if (
    elements(
      root,
      (element) =>
        hasClass(element, 'pager-next') ||
        attr(element, 'rel')?.toLowerCase().split(/\s+/u).includes('next') ===
          true,
    ).length > 0
  ) {
    invalid(kind, 'pagination');
  }

  const candidates: Table[] = [];

  for (const element of elements(root, (node) => node.tagName === 'table')) {
    const head = children(element).find((node) => node.tagName === 'thead');
    if (head === undefined) continue;

    const headers = elements(head, (node) => node.tagName === 'th').map(text);

    if (!required.every((name) => headers.includes(name))) continue;

    if (new Set(headers).size !== headers.length) {
      invalid(kind, 'headers');
    }

    const tbody = single(
      children(element).filter((node) => node.tagName === 'tbody'),
      kind,
      'tbody',
    );

    const rows = children(tbody)
      .filter((node) => node.tagName === 'tr')
      .map((row) => children(row).filter((node) => node.tagName === 'td'));

    candidates.push({ headers, rows });
  }

  return single(candidates, kind, 'table');
}

function cell(
  headers: readonly string[],
  row: readonly Element[],
  name: string,
  kind: ChoirGeniusRecordKind,
): Element {
  const element = row[headers.indexOf(name)];

  if (element === undefined) invalid(kind, 'columns');

  return element;
}

function operation(
  parent: Element,
  label: string,
  kind: ChoirGeniusRecordKind,
): string {
  const links = elements(
    parent,
    (node) => node.tagName === 'a' && text(node) === label,
  );

  const href = attr(single(links, kind, 'operations'), 'href');

  if (href === undefined) invalid(kind, 'operations');

  return href;
}

export function parseVocabularyIndex(
  body: string,
  expectedTotal?: number,
): Vocabulary[] {
  const kind = catalogKinds.label;
  const { headers, rows } = table(body, kind, ['Name', 'Actions']);

  if (expectedTotal !== undefined && rows.length !== expectedTotal) {
    invalid(kind, 'vocabularies.total');
  }

  const found = new Set<Vocabulary>();

  for (const row of rows) {
    if (row.length !== headers.length) invalid(kind, 'columns');

    const href = operation(
      cell(headers, row, 'Actions', kind),
      'manage terms',
      kind,
    );

    const match = /^\/settings\/vocabs\/([a-z0-9_]+)$/u.exec(href);
    const name = match?.[1];

    if (name === undefined) invalid(kind, 'vocabularies.path');

    // Other vocabularies have no Phase 0 account-record representation.
    if (name === 'label' || name === 'subgroup' || name === 'voice_part') {
      if (found.has(name)) invalid(kind, 'vocabularies.duplicate');
      found.add(name);
    }
  }

  if (found.size !== 3) invalid(kind, 'vocabularies.missing');

  return [...found];
}

function inputValue(
  headers: readonly string[],
  row: readonly Element[],
  name: string,
  kind: ChoirGeniusRecordKind,
): string | undefined {
  if (!headers.includes(name)) return undefined;

  const inputs = elements(
    cell(headers, row, name, kind),
    (node) => node.tagName === 'input' && attr(node, 'type') === 'text',
  );

  if (inputs.length === 0) return undefined;

  return optional(attr(single(inputs, kind, 'columns'), 'value'));
}

export function parseCatalog(
  vocabulary: Vocabulary | 'event_type',
  body: string,
): CatalogTerm[] {
  const kind =
    vocabulary === 'event_type'
      ? 'choirgenius.event_type'
      : catalogKinds[vocabulary];
  const { headers, rows } = table(body, kind, ['Name', 'Operations']);

  const firstCell = rows[0]?.[0];

  if (
    rows.length === 1 &&
    rows[0]?.length === 1 &&
    firstCell !== undefined &&
    attr(firstCell, 'colspan') === String(headers.length) &&
    text(firstCell) === 'No terms available. Add term.'
  ) {
    return [];
  }

  if (rows.length === 0) invalid(kind, 'terms');

  const seen = new Set<string>();

  return rows.map((row): CatalogTerm => {
    if (row.length !== headers.length) invalid(kind, 'columns');

    const href = operation(
      cell(headers, row, 'Operations', kind),
      'edit',
      kind,
    );

    const match = /^\/taxonomy\/term\/([0-9]+)\/edit(?:\?[^#]*)?$/u.exec(href);

    const rawId = match?.[1];

    if (rawId === undefined || rawId.length > 512) {
      invalid(kind, 'term.id');
    }

    const id = decimalId(rawId);

    if (seen.has(id)) invalid(kind, 'term.id');
    seen.add(id);

    const rawName = text(cell(headers, row, 'Name', kind));

    // Split only the final parenthesized machine key.
    // Preserve unfamiliar forms intact for review.
    const parts = /^(.+)\s+\(([^()\s]+)\)$/u.exec(rawName);
    const name = clean(parts?.[1] ?? rawName);
    const machineKey = optional(parts?.[2]);

    if (name.length === 0) invalid(kind, 'term.name');

    const abbreviation =
      vocabulary === 'voice_part'
        ? inputValue(headers, row, 'Abbreviation', kind)
        : undefined;

    const color =
      vocabulary === 'voice_part'
        ? inputValue(headers, row, 'Color', kind)
        : undefined;

    return {
      id,
      name,
      ...(machineKey ? { machineKey } : {}),
      ...(abbreviation ? { abbreviation } : {}),
      ...(color ? { color } : {}),
    };
  });
}

export interface ParsedCatalogs {
  label: readonly CatalogTerm[];
  subgroup: readonly CatalogTerm[];
  voice_part: readonly CatalogTerm[];
}

export interface CatalogEntry {
  kind: CatalogKind;
  externalId: string;
  record: ChoirGeniusCatalogRecord;
}

export interface CatalogIssue {
  accountIndex: number;
  field: 'labels' | 'subgroups' | 'roles' | 'voicePart';
  reason: 'unknown_id' | 'conflicting_name' | 'ambiguous' | 'unmatched';
}

export interface CatalogResult {
  entries: CatalogEntry[];
  issues: CatalogIssue[];
}

// Catalogs carry source IDs through the existing typed record payload.
export function buildCatalogRecords(
  catalogs: ParsedCatalogs,
  accounts: readonly ParsedAccount[],
): CatalogResult {
  const entries: CatalogEntry[] = [];
  const issues: CatalogIssue[] = [];

  function add(kind: CatalogKind, id: string, name: string): CatalogEntry {
    const entry = {
      kind,
      externalId: id,
      record: checked(
        ChoirGeniusCatalogRecord,
        { externalId: id, name, accountCount: 0 },
        kind,
        'term',
      ),
    };

    entries.push(entry);
    return entry;
  }

  function index(vocabulary: Vocabulary): Map<string, CatalogEntry> {
    const result = new Map<string, CatalogEntry>();
    const kind = catalogKinds[vocabulary];

    for (const term of catalogs[vocabulary]) {
      if (result.has(term.id)) invalid(kind, 'term.id');
      result.set(term.id, add(kind, term.id, term.name));
    }

    return result;
  }

  const labels = index('label');
  const subgroups = index('subgroup');
  const voices = index('voice_part');
  const roles = new Map<string, CatalogEntry>();
  const voiceNames = new Map<string, CatalogEntry[]>();

  for (const entry of voices.values()) {
    const matches = voiceNames.get(entry.record.name) ?? [];
    matches.push(entry);
    voiceNames.set(entry.record.name, matches);
  }

  function countAssignments(
    accountIndex: number,
    field: 'labels' | 'subgroups' | 'roles',
    values: readonly Assignment[],
    catalog: Map<string, CatalogEntry>,
  ): void {
    const counted = new Set<string>();

    for (const assignment of values) {
      let entry = catalog.get(assignment.id);

      if (entry === undefined && field === 'roles') {
        entry = add('choirgenius.role', assignment.id, assignment.name);
        catalog.set(assignment.id, entry);
      }

      if (entry === undefined) {
        issues.push({ accountIndex, field, reason: 'unknown_id' });
        continue;
      }

      if (entry.record.name !== assignment.name) {
        issues.push({ accountIndex, field, reason: 'conflicting_name' });
      }

      if (!counted.has(assignment.id)) {
        entry.record.accountCount++;
        counted.add(assignment.id);
      }
    }
  }

  for (const [accountIndex, account] of accounts.entries()) {
    countAssignments(accountIndex, 'labels', account.labels, labels);
    countAssignments(accountIndex, 'subgroups', account.subgroups, subgroups);
    countAssignments(accountIndex, 'roles', account.roles, roles);

    const voice = account.record.voicePart;
    if (voice === undefined) continue;

    const matches = voiceNames.get(voice) ?? [];
    const match = matches[0];

    if (matches.length === 1 && match !== undefined) {
      match.record.accountCount++;
    } else {
      issues.push({
        accountIndex,
        field: 'voicePart',
        reason: matches.length === 0 ? 'unmatched' : 'ambiguous',
      });
    }
  }

  return { entries, issues };
}
