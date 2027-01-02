// Build-time only. No route in the SPA or preview can load this generator.
import { RSVP_VALUES } from '@tactus/domain';
import { generateOrg, PROFILE_KEYS } from '@tactus/synthetic';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createIntl } from 'react-intl';
import { z } from 'zod';
import { SPA_HEADERS } from './security-headers.ts';
import { demoMessages as m } from './src/demo-messages.ts';
import { formatEventTime, formatNumber } from './src/format/index.ts';

const locale = 'en';
const { formatMessage: text } = createIntl({ locale, messages: {} });
const roles = ['member', 'leader', 'admin'] as const;
type Role = (typeof roles)[number];
const page = (role: Role) =>
  role === 'member' ? 'index.html' : role + '.html';
const profile = z.enum(PROFILE_KEYS);
export const DEMO_HEADERS = {
  ...SPA_HEADERS,
  'Content-Security-Policy':
    "default-src 'none'; style-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
};

function scenario(input: unknown) {
  const selected = profile.safeParse(input);
  if (!selected.success) throw new Error('Choose a fictional catalog profile.');
  const { rows, handles } = generateOrg({
    seed: 'walkthrough',
    shape: selected.data,
  });
  const choir = rows.org[0];
  const event = rows.event.find((row) => row.id === handles.nextRehearsal);
  const cycle = rows.production.find((row) => row.id === event?.productionId);
  const season = rows.season.find((row) => row.id === cycle?.seasonId);
  if (!choir || !event || !cycle || !season)
    throw new Error('Incomplete walkthrough fixture.');
  const replies = rows.rsvp.filter((row) => row.eventId === event.id);
  const own = replies.find((row) => row.orgPersonId === handles.member)?.value;
  const answer = RSVP_VALUES.find((value) => value === own);
  const timeZone = event.timeZone;
  const eventDate = event.startsAt.toZonedDateTimeISO(timeZone).toPlainDate();
  const options = { locale, timeZone, eventDate, showZone: true };
  // Project only the visible directory values and synthetic aggregates. Never serialize a plan.
  return {
    choir: choir.name,
    cycle: cycle.name,
    season: season.name,
    parts: rows.section
      .filter(
        (row) => row.ensembleId === cycle.ensembleId && !row.parentSectionId,
      )
      .map((row) => row.name),
    date: eventDate.toLocaleString(locale, { dateStyle: 'full' }),
    time: [event.startsAt, event.endsAt]
      .map((at) => formatEventTime(at, options))
      .join(' – '),
    answer: text(answer ? m[answer] : m.missing),
    total: replies.length,
    counts: RSVP_VALUES.map((value) => ({
      label: text(m[value]),
      count: replies.filter((row) => row.value === value).length,
    })),
  };
}

type Scenario = ReturnType<typeof scenario>;

function fact(label: string, value: string) {
  return h('div', { key: label }, h('dt', null, label), h('dd', null, value));
}

function panel(role: Role, data: Scenario) {
  switch (role) {
    case 'member':
      return h(
        'dl',
        null,
        fact(text(m.current), data.cycle),
        fact(text(m.answer), data.answer),
      );
    case 'leader':
      return h(
        'section',
        null,
        h('h3', null, text(m.responses, { count: data.total })),
        h(
          'dl',
          null,
          data.counts
            .filter(({ count }) => count > 0)
            .map(({ label, count }) =>
              fact(label, formatNumber(count, { locale })),
            ),
        ),
      );
    case 'admin':
      return h(
        'dl',
        null,
        fact(text(m.season), data.season),
        fact(text(m.current), data.cycle),
        fact(text(m.sections), new Intl.ListFormat(locale).format(data.parts)),
      );
  }
}

function documentFor(title: string, content: ReactNode) {
  const tree = h(
    'html',
    { lang: locale, dir: 'ltr' },
    h(
      'head',
      null,
      h('meta', { charSet: 'utf-8' }),
      h('meta', {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1',
      }),
      h('title', null, title + ' · Tactus'),
      h('link', { rel: 'stylesheet', href: '/tour.css' }),
    ),
    h(
      'body',
      null,
      h(
        'header',
        null,
        h('strong', null, 'Tactus'),
        h('span', null, text(m.fiction)),
      ),
      h('main', null, content),
    ),
  );
  return '<!doctype html>' + renderToStaticMarkup(tree);
}

function walkthrough(role: Role, data: Scenario) {
  const action = { member: m.edit, leader: m.remind, admin: m.invite }[role];
  return documentFor(
    text(m[role]),
    h(
      'article',
      null,
      h('h1', null, data.choir),
      h(
        'nav',
        { 'aria-label': text(m.switch) },
        roles.map((item) =>
          h(
            'a',
            {
              key: item,
              href: '/' + page(item),
              'aria-current': item === role ? 'page' : undefined,
            },
            text(m[item]),
          ),
        ),
      ),
      h(
        'div',
        { className: 'layout' },
        h(
          'section',
          { className: 'guide' },
          h('h2', null, text(m[`${role}Heading`])),
          h('p', null, text(m[`${role}Body`])),
          h(
            'details',
            null,
            h('summary', null, text(m.help)),
            h('p', null, text(m.organizer)),
            h('p', null, text(m.code)),
          ),
        ),
        h(
          'section',
          { className: 'card' },
          h('h2', null, text(m.rehearsal)),
          h('p', { className: 'date' }, data.date),
          h('p', { className: 'time' }, data.time),
          panel(role, data),
          h(
            'button',
            { type: 'button', disabled: true, 'aria-describedby': 'read-only' },
            text(action),
          ),
          h('p', { id: 'read-only' }, text(m.blocked)),
        ),
      ),
    ),
  );
}

export async function demoFiles(input: unknown = 'chamber') {
  const data = scenario(input);
  const tokens = await readFile(
    new URL(import.meta.resolve('@tactus/ui-tokens/tokens.css')),
    'utf8',
  );
  const css = await readFile(new URL('./demo.css', import.meta.url), 'utf8');
  const files = new Map<string, string>();
  for (const role of roles) files.set(page(role), walkthrough(role, data));
  files.set(
    '404.html',
    documentFor(
      text(m.notfound),
      h(
        'article',
        null,
        h('h1', null, text(m.notfound)),
        h('a', { href: '/index.html' }, text(m.restart)),
      ),
    ),
  );
  files.set('tour.css', tokens + '\n' + css);
  files.set(
    '_headers',
    [
      '/*',
      ...Object.entries(DEMO_HEADERS).map(
        ([name, value]) => '  ' + name + ': ' + value,
      ),
      '',
    ].join('\n'),
  );
  return files;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1) throw new Error('Choose one fictional catalog profile.');
  const files = await demoFiles(args[0]);
  const output = new URL('./node_modules/.tactus-demo/', import.meta.url);
  await mkdir(output, { recursive: true });
  for (const [name, contents] of files)
    await writeFile(new URL(name, output), contents);
}
