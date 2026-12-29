import { canary, expectNoCanaries } from '@tactus/observability/testing';
import MarkdownIt from 'markdown-it';
import { expect, onTestFinished, test, vi } from 'vitest';
import { CATALOGS, projectMergeData } from './catalogs/index.ts';
import {
  compileSystemTemplate,
  compileTemplate,
  renderTemplate,
  TemplateRenderError,
} from './engine.ts';

const catalog = CATALOGS.production_start_relative;
const opts = { locale: 'en-US', timeZone: 'America/New_York' };
const first = '{{ recipient.first_name }}';
const person = (first_name: string) => ({ recipient: { first_name } });
function compile(body: string, subject = 'Subject') {
  const t = compileTemplate({ subject, body }, catalog);
  if ('issues' in t) throw new Error('Expected valid template');
  return t;
}
function issues(body: string) {
  const t = compileTemplate({ subject: 'hello', body }, catalog);
  if (!('issues' in t)) throw new Error('Expected invalid template');
  return t.issues;
}

test.each([
  'include',
  'render',
  'layout',
  'block',
  'raw',
  'tablerow',
  'cycle',
  'increment',
  'decrement',
  '#',
])('forbids %s during parsing', (tag) => {
  expect(issues('{% ' + tag + " 'x' %}")[0]).toMatchObject({
    code: 'forbidden_tag',
    part: 'body',
    line: 1,
    column: 1,
  });
});
test.each(['date', 't', 'sample', 'json', 'unknown', 'escape_once'])(
  'rejects filter %s',
  (filter) => {
    expect(issues('{{ now | ' + filter + ' }}')[0]).toMatchObject({
      code: 'unknown_filter',
      path: filter,
    });
  },
);
test('rejects invalid syntax, oversize input, and undeclared reads even through aliases, lists and filters', () => {
  expect(issues('{% if now %}')[0]?.code).toBe('syntax');
  expect(issues('x'.repeat(20001))[0]?.code).toBe('too_large');
  expect(issues('line\n{{ recipient.note }}')).toEqual([
    {
      code: 'unknown_field',
      path: 'recipient.note',
      part: 'body',
      line: 2,
      column: 4,
    },
  ]);
  for (const body of [
    '{{ recipient.constructor }}',
    '{{ recipient.__proto__ }}',
    '{{ recipient.prototype }}',
    '{% assign x = recipient %}{{ x.note }}',
    '{% for e in production.events %}{{ e.note }}{% endfor %}',
    "{{ production.events | map: 'note' }}",
    "{{ production.events | where:'note' }}",
    '{{ now | append:recipient.bad }}',
    '{% liquid\n echo recipient.note\n%}',
  ])
    expect(issues(body)[0]?.code, body).toBe('unknown_field');
  for (const body of [
    '{{ recipient[k] }}',
    '{{ [recipient.first_name] }}',
    '{{ production.events | map:recipient.first_name }}',
  ])
    expect(issues(body)[0]?.code, body).toBe('dynamic_access');
});

test('recurring templates require the unanswered list only when it is read, including via aliases and property filters', () => {
  function required(body: string, subject = 'Subject') {
    const t = compileTemplate({ subject, body }, CATALOGS.recurring);
    if ('issues' in t) throw new Error('Expected valid recurring template');
    return t.requiredLists;
  }
  const lists = new Set(['recipient.unanswered_events']);
  expect(required('Body', '{{ recipient.unanswered_events | size }}')).toEqual(
    lists,
  );
  expect(
    required(
      '{% assign who = recipient %}{{ who.unanswered_events[0].title }}',
    ),
  ).toEqual(lists);
  for (const filter of ['map', 'sort', 'where']) {
    expect(
      required(
        `{{ recipient | sort | ${filter}: 'unanswered_events' | size }}`,
      ),
    ).toEqual(lists);
  }
  expect(
    required(
      '{% for recipient in context_production.events %}{{ recipient.title }}{% endfor %}',
    ),
  ).toEqual(new Set());
});

test('invariant 21: only declared primitives survive projection, even in lists or an alias', async () => {
  const privateValue = canary('secret');
  const data = {
    secret: privateValue,
    recipient: { first_name: 'Jo', secret: privateValue },
    production: { events: [{ title: 'one', secret: privateValue }] },
  };
  expectNoCanaries(projectMergeData(catalog, data), [privateValue]);
  const body =
    "{% assign x = recipient %}{% echo x.first_name %}: {% for e in production.events %}{{ e.title }}{% endfor %} {{ production.events | map:'title' | join:',' }}";
  const rendered = await renderTemplate(compile(body), data, opts);
  expect(rendered.text).toBe('Jo: one one');
  expectNoCanaries(rendered, [privateValue]);
  const error: unknown = await renderTemplate(
    compile(first),
    { recipient: { first_name: { secret: privateValue } } },
    opts,
  ).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TemplateRenderError);
  expectNoCanaries(error, [privateValue]);
});

test.each([
  '[click](https://evil.example)',
  '<script>alert(1)</script>',
  '# Heading',
  '\n# Heading',
])('escapes member Markdown and HTML in %s', async (name) => {
  for (const source of [
    first,
    '{{ recipient.first_name | raw }}',
    '{% echo recipient.first_name %}',
  ]) {
    const { html, text } = await renderTemplate(
      compile(source),
      person(name),
      opts,
    );
    expect(html).not.toMatch(/<(a |script|h1)/);
    expect(html).toContain(
      name.trim().replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    );
    expect(text).not.toContain('\n');
    expect(text).toContain('\\');
  }
});
test('disables author HTML and restricts link schemes', async () => {
  const { html } = await renderTemplate(
    compile(
      '<b>tag</b> [x](javascript:alert(1)) [r](/relative) [s](https://example.test) [h](http://example.test) [m](mailto:a@example.test)',
    ),
    {},
    opts,
  );
  expect(html).toContain('&lt;b&gt;');
  expect(html.match(/href="/g)).toHaveLength(3);
  expect(html).not.toMatch(/href="(?:javascript|\/)/);
});

test('plain subject is flattened, trimmed and capped, and system HTML always escapes data', async () => {
  const name = ' <Jo & "Al">\r\nBcc: x@example.test ';
  const t = compileSystemTemplate(
    {
      subject: first,
      text: first,
      html: '<b>{{ recipient.first_name | raw }}</b>',
    },
    catalog,
  );
  expect(await renderTemplate(t, person(name), opts)).toEqual({
    subject: '<Jo & "Al">  Bcc: x@example.test',
    text: name,
    html: '<b> &lt;Jo &amp; &quot;Al&quot;&gt;\r\nBcc: x@example.test </b>',
  });
  expect(
    (await renderTemplate(compile('', first), person('x'.repeat(220)), opts))
      .subject,
  ).toHaveLength(200);
});

test.each(['\\u0000', '\\ud800', '\\udfff'])(
  'rejects a Liquid literal that renders %s in any output part',
  async (escape) => {
    const invalid = '{{ "' + escape + '" }}';
    for (const [template, part] of [
      [compile('Body', invalid), 'subject'],
      [compile(invalid), 'body'],
      [
        compileSystemTemplate(
          { subject: 'Subject', text: 'Body', html: invalid },
          catalog,
        ),
        'body',
      ],
    ] as const) {
      await expect(renderTemplate(template, {}, opts)).rejects.toMatchObject({
        message: 'Template rendering failed',
        issue: { code: 'syntax', part, line: 1, column: 1 },
      });
    }
  },
);

test('preserves a valid surrogate pair rendered by Liquid', async () => {
  const literal = '{{ "\\ud834\\udd1e" }}';
  expect(await renderTemplate(compile(literal, literal), {}, opts)).toEqual({
    subject: '𝄞',
    text: '𝄞',
    html: '<p>𝄞</p>\n',
  });
});

test('nested loops are bounded', async () => {
  const data = {
    production: {
      events: Array.from({ length: 10000 }, () => ({ title: 'Example' })),
    },
  };
  const source =
    '{% for a in production.events %}{% for b in production.events %}{{ b.title }}{% endfor %}{% endfor %}';
  await expect(
    renderTemplate(compile(source), data, opts),
  ).rejects.toBeInstanceOf(TemplateRenderError);
}, 1000);

// Keep CPU scheduling from deciding whether the allocation or time limit wins.
function freezeRenderTimer() {
  vi.useFakeTimers({ toFake: ['performance'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

test('Markdown and expanded HTML share the body allocation limit', async () => {
  freezeRenderTimer();
  const t = compile(first);
  const plain = 'a'.repeat(150_000);
  expect((await renderTemplate(t, person(plain), opts)).html).toBe(
    '<p>' + plain + '</p>\n',
  );
  // Quotes expand to &quot;. Each part fits separately, but the two
  // strings together exceed the budget even before parser allocations.
  await expect(
    renderTemplate(t, person('"'.repeat(150_000)), opts),
  ).rejects.toMatchObject({ code: 'too_large' });
});

test.each([
  ['line indexes', '\n'.repeat(15_000)],
  ['list tokens', '- Song\n'.repeat(1000)],
  ['inline tokens', '**Song** '.repeat(1500)],
])(
  'Markdown %s count against the budget before HTML serialization',
  async (_, block) => {
    freezeRenderTimer();
    const t = compile(
      '{% for e in production.events %}' + block + '{% endfor %}',
    );
    const events = Array.from({ length: 12 }, () => ({ title: 'Song' }));
    const render = vi.spyOn(MarkdownIt.Renderer.prototype, 'render');
    onTestFinished(() => {
      render.mockRestore();
    });
    await expect(
      renderTemplate(t, { production: { events } }, opts),
    ).rejects.toMatchObject({ code: 'too_large' });
    expect(render).not.toHaveBeenCalled();
  },
);

test('the body deadline still applies when Markdown finishes rendering HTML', async () => {
  freezeRenderTimer();
  const render = vi
    .spyOn(MarkdownIt.Renderer.prototype, 'render')
    .mockImplementationOnce(() => {
      vi.advanceTimersByTime(101);
      return '<p>Song</p>\n';
    });
  onTestFinished(() => {
    render.mockRestore();
  });
  await expect(renderTemplate(compile('Song'), {}, opts)).rejects.toMatchObject(
    {
      code: 'too_large',
      message: 'Template rendering failed',
    },
  );
  expect(render).toHaveBeenCalledOnce();
});

test('local time respects DST and the optional zone', async () => {
  const t = compile(
    "{{ now | date_local:'time' }} / {{ now | date_local:'time','UTC' }}",
  );
  expect(
    (await renderTemplate(t, { now: '2026-03-08T06:30:00Z' }, opts)).text,
  ).toContain('1:30 AM / 6:30 AM');
  expect(
    (await renderTemplate(t, { now: '2026-03-08T07:30:00Z' }, opts)).text,
  ).toContain('3:30 AM / 7:30 AM');
  for (const value of [
    "'now'",
    "'2026-01-01'",
    "'2026-01-01T00:00:00Z'",
    'recipient.first_name',
  ]) {
    await expect(
      renderTemplate(
        compile('{{ ' + value + " | date_local:'time' }}"),
        person('2026-01-01T00:00:00Z'),
        opts,
      ),
    ).rejects.toBeInstanceOf(TemplateRenderError);
  }
});

test('system text uses named ICU arguments, plurals, fallback and a closed dictionary', async () => {
  const text = "{{ 'event_count' | t: name:recipient.first_name, count:2 }}";
  const html = "{{ '' | t:'event_count', name:recipient.first_name, count:1 }}";
  const t = compileSystemTemplate({ subject: first, text, html }, catalog);
  expect(
    await renderTemplate(t, person('Jo'), { ...opts, locale: 'zz-XX' }),
  ).toMatchObject({
    text: 'Jo, you have 2 events.',
    html: 'Jo, you have 1 event.',
  });
  await expect(
    renderTemplate(
      compileSystemTemplate(
        { subject: first, text: "{{ 'missing' | t }}", html },
        catalog,
      ),
      person('Jo'),
      opts,
    ),
  ).rejects.toBeInstanceOf(TemplateRenderError);
  expect(() =>
    compileSystemTemplate(
      { subject: first, text: '{{ unknown }}', html },
      catalog,
    ),
  ).toThrow(TemplateRenderError);
});

test('render errors never retain the failing value or Liquid diagnostics', async () => {
  const secret = canary('invalid-instant');
  const error: unknown = await renderTemplate(
    compile("{{ now | date_local:'date' }}"),
    { now: secret },
    opts,
  ).catch((err: unknown) => err);
  expect(error).toBeInstanceOf(TemplateRenderError);
  expect(error).toMatchObject({
    message: 'Template rendering failed',
    code: 'syntax',
  });
  expectNoCanaries(error, [secret]);
});

test('escape state and zones are isolated between concurrent recipients and parts', async () => {
  const body = "{{ recipient.first_name }} {{ now | date_local:'time' }}";
  const compiled = compile(body, body);
  const data = { ...person('A&B'), now: '2026-03-08T06:30:00Z' };
  const [ny, utc] = await Promise.all([
    renderTemplate(compiled, data, opts),
    renderTemplate(compiled, data, { ...opts, timeZone: 'UTC' }),
  ]);
  expect(ny).toMatchObject({
    subject: 'A&B 1:30 AM',
    html: '<p>A&amp;B 1:30 AM</p>\n',
  });
  expect(utc).toMatchObject({
    subject: 'A&B 6:30 AM',
    html: '<p>A&amp;B 6:30 AM</p>\n',
  });
});

test.each([
  "map:'title' | join:', '",
  "sort:'title' | size",
  "where:'title' | size",
])(
  'requires an own projected field on every list item for %s',
  async (filter) => {
    const t = compile('{{ production.events | ' + filter + ' }}');
    const inherited: unknown = Object.create({ title: 'Inherited' });
    for (const events of [
      [{ title: 'Winter' }, {}],
      [{}],
      [{ title: 123 }],
      [inherited],
    ]) {
      await expect(
        renderTemplate(t, { production: { events } }, opts),
      ).rejects.toMatchObject({
        code: 'unknown_field',
        message: 'Template rendering failed',
      });
    }
  },
);

test('sorting and mapping retain typed instants without changing the source order', async () => {
  const t = compile(
    "{{ production.events | sort:'starts_at' | map:'starts_at' | first | date_local:'time', 'UTC' }} {{ production.events[0].title }}",
  );
  const events = [
    { title: 'Later', starts_at: '2026-03-08T07:30:00Z' },
    { title: 'Earlier', starts_at: '2026-03-08T06:30:00Z' },
  ];
  expect((await renderTemplate(t, { production: { events } }, opts)).text).toBe(
    '6:30 AM Later',
  );
});

test('literal list lookups, property filters, aliases and the event zone compose safely', async () => {
  const t = compile(
    "{% assign events = production.events | where:'title','Show' %}{% for e in events %}{{ forloop.index }}. {{ e.starts_at | date_local:'time', e.time_zone }}{% endfor %}",
  );
  const data = {
    production: {
      events: [
        { title: 'Other' },
        { title: 'Show', starts_at: '2026-03-08T06:30:00Z', time_zone: 'UTC' },
      ],
    },
  };
  expect((await renderTemplate(t, data, opts)).text).toBe('1. 6:30 AM');
  expect(
    (
      await renderTemplate(
        compile('{{ production.events[1].title }}'),
        data,
        opts,
      )
    ).text,
  ).toBe('Show');
});

test('reversed works without an offset and still checks loop fields', async () => {
  const loop = '{% for e in production.events reversed %}';
  const t = compile(loop + '{{ e.title }}{% endfor %}');
  const events = [{ title: 'First' }, { title: 'Second' }];
  expect((await renderTemplate(t, { production: { events } }, opts)).text).toBe(
    'SecondFirst',
  );
  expect(issues(loop + '{{ e.secret }}{% endfor %}')[0]).toMatchObject({
    code: 'unknown_field',
    path: 'e.secret',
  });
  expect(
    issues(
      '{% for e in production.events reversed limit:recipient.secret %}{% endfor %}',
    )[0],
  ).toMatchObject({ code: 'unknown_field', path: 'recipient.secret' });
});

test('offset:continue resumes the preceding loop over the same list', async () => {
  const t = compile(
    '{% for e in production.events limit:1 %}{{ e.title }}{% endfor %}' +
      '{% for e in production.events offset:continue %} / {{ e.title }}{% endfor %}',
  );
  const events = [{ title: 'First' }, { title: 'Second' }, { title: 'Third' }];
  expect((await renderTemplate(t, { production: { events } }, opts)).text).toBe(
    'First / Second / Third',
  );
});

test.each(['reversed', 'offset:continue', 'limit:4096'])(
  'charges the %s list copy even if the loop breaks immediately',
  async (modifier) => {
    freezeRenderTimer();
    // Restart e each round so offset:continue copies all but the first item.
    const t = compile(
      '{% for round in production.events limit:256 %}' +
        '{% for e in production.events limit:1 %}{% break %}{% endfor %}' +
        '{% for e in production.events ' +
        modifier +
        ' %}{% break %}{% endfor %}{% endfor %}',
    );
    const render = (length: number) => {
      const events = Array.from({ length }, () => ({ title: 'Song' }));
      return renderTemplate(t, { production: { events } }, opts);
    };
    expect((await render(2048)).text).toBe('');
    await expect(render(4096)).rejects.toMatchObject({ code: 'too_large' });
  },
);

test('only a bare continue in a for offset is exempt from field validation', () => {
  for (const body of [
    '{{ continue }}',
    '{% for e in production.events limit:continue %}{% endfor %}',
    '{% for e in production.events offset:continue.secret %}{% endfor %}',
    "{% for e in production.events offset:['continue'] %}{% endfor %}",
    '{% for e in production.events offset:continue %}{{ continue }}{% endfor %}',
  ])
    expect(issues(body)[0]?.code, body).toBe('unknown_field');
  expect(
    issues(
      '{% for e in production.events offset:continue[key] %}{% endfor %}',
    )[0]?.code,
  ).toBe('dynamic_access');
});

test.each(['===', '~~~'])(
  'a member name cannot turn neighboring lines into a heading or code block (%s)',
  async (name) => {
    const { html } = await renderTemplate(
      compile('Welcome\n' + first + '\n**Next**'),
      person(name),
      opts,
    );
    expect(html).toBe('<p>Welcome\n' + name + '\n<strong>Next</strong></p>\n');
  },
);

test('date_local checks executed assignments, including loop-carried aliases', async () => {
  const iso = '2026-03-08T06:30:00Z';
  const data = {
    now: iso,
    production: { events: [{ starts_at: iso }, { starts_at: iso }] },
  };
  const literal = "{% assign x = '2026-03-08T06:30:00Z' %}";
  const date = "{% assign alias = x %}{{ alias | date_local:'time' }}";
  for (const source of [
    literal + '{% if false %}{% assign x = now %}{% endif %}' + date,
    literal + '{% unless true %}{% assign x = now %}{% endunless %}' + date,
    literal +
      '{% case 1 %}{% when 2 %}{% assign x = now %}{% endcase %}' +
      date,
    literal +
      '{% for e in production.events limit:0 %}{% assign x = now %}{% endfor %}' +
      date,
    '{% assign x = now %}{% for e in production.events %}' +
      date +
      literal +
      '{% endfor %}',
    '{% assign x = now %}{% for e in production.events %}' +
      literal +
      '{% endfor %}' +
      date,
  ])
    await expect(
      renderTemplate(compile(source), data, opts),
      source,
    ).rejects.toBeInstanceOf(TemplateRenderError);
  expect(
    (
      await renderTemplate(
        compile(
          literal + '{% if true %}{% assign x = now %}{% endif %}' + date,
        ),
        data,
        opts,
      )
    ).text,
  ).toBe('1:30 AM');
});

test.each(['url_encode', 'escape'])(
  'accounts for intermediate %s results even when never output',
  async (filter) => {
    const body = (
      '{% assign unused = recipient.first_name | ' +
      filter +
      ' %}'
    ).repeat(24);
    const result = renderTemplate(
      compile(body),
      person('&'.repeat(16000)),
      opts,
    );
    await expect(result).rejects.toMatchObject({ code: 'too_large' });
  },
);

test.each([
  ['upcase', 'ß'],
  ['downcase', 'İ'],
  ['capitalize', 'İ'],
])(
  'charges Unicode expansion in unused %s assignments',
  async (filter, letter) => {
    freezeRenderTimer();
    // 512,000 input units fit once. Each ß uppercases to SS and each İ
    // lowercases to i plus a combining dot (except the initial capital).
    const t = compile(
      ('{% assign unused = recipient.first_name | ' + filter + ' %}').repeat(
        32,
      ),
    );
    expect(
      (await renderTemplate(t, person('a'.repeat(16_000)), opts)).text,
    ).toBe('');
    await expect(
      renderTemplate(t, person(letter.repeat(16_000)), opts),
    ).rejects.toMatchObject({ code: 'too_large' });
  },
);

test('Unicode casing sees the whole text of a mapped list', async () => {
  const t = compile("{{ production.events | map:'title' | downcase }}");
  const events = [{ title: 'ΟΣ' }, { title: 'ΟΣ' }];
  // Only the last sigma is at the end of the joined word.
  expect((await renderTemplate(t, { production: { events } }, opts)).text).toBe(
    'οσος',
  );
});

test('shrinking replace charges split entries even when the result is empty', async () => {
  freezeRenderTimer();
  const t = compile(
    "{% assign unused = recipient.first_name | replace:'a','' %}".repeat(64),
  );
  expect((await renderTemplate(t, person('a'.repeat(1_000)), opts)).text).toBe(
    '',
  );
  await expect(
    renderTemplate(t, person('a'.repeat(16_000)), opts),
  ).rejects.toMatchObject({ code: 'too_large' });
});

test.each(["titles,'x'", "'x',titles"])(
  'charges temporary list joins for replace:%s even with no matches',
  async (args) => {
    freezeRenderTimer();
    const t = compile(
      "{% assign titles = production.events | map:'title' %}" +
        ("{% assign unused = 'a' | replace:" + args + ' %}').repeat(32),
    );
    const events = [
      { title: 'b'.repeat(16_000) },
      { title: 'c'.repeat(16_000) },
    ];
    await expect(
      renderTemplate(t, { production: { events } }, opts),
    ).rejects.toMatchObject({ code: 'too_large' });
  },
);

test('replace treats replacements literally and keeps Unicode code points intact', async () => {
  const t = compile(
    "{{ 'a🎵' | replace:'',':' }} {{ 'aaa' | replace:'aa','$$' }}",
  );
  expect((await renderTemplate(t, {}, opts)).text).toBe(':a:🎵: $$a');
});

test('URL encoding keeps UTF-8 characters across chunk boundaries and uses plus for spaces', async () => {
  const value = 'a'.repeat(4095) + '🎵 %';
  const t = compile(
    '{% assign x = recipient.first_name | url_encode %}{{ x }}',
  );
  expect((await renderTemplate(t, person(value), opts)).text).toBe(
    'a'.repeat(4095) + '%F0%9F%8E%B5\\+%25',
  );
});

test('loop assignments, reassignments and captures survive endfor without leaking the iterator', async () => {
  const data = {
    production: { events: [{ title: 'First' }, { title: 'Last' }] },
  };
  const loop =
    '{% for e in production.events %}{% assign last_event = e %}{% capture label %}{{ forloop.index }} {{ e.title }}{% endcapture %}{% endfor %}';
  const t = compile(
    '{% assign last_event = recipient %}' +
      loop +
      '{{ last_event.title }} {{ label }}',
  );
  expect(
    (await renderTemplate(t, { ...data, ...person('Jo') }, opts)).text,
  ).toBe('Last 2 Last');
  for (const path of [
    'last_event.first_name',
    'last_event.secret',
    'e.title',
    'forloop.index',
  ]) {
    expect(issues(loop + '{{ ' + path + ' }}')[0]?.code).toBe('unknown_field');
  }
  await expect(
    renderTemplate(
      compile(loop + '{{ last_event.title }}'),
      { production: { events: [] } },
      opts,
    ),
  ).rejects.toBeInstanceOf(TemplateRenderError);
});

test('loop locals shadow bottom-scope writes until the end of each nested loop', async () => {
  const data = { ...person('Jo'), production: { events: [{ title: 'Show' }] } };
  const t = compile(
    '{% for e in production.events %}{% assign e = recipient %}{% for f in production.events %}{% assign saved = e %}{% endfor %}{{ e.title }} {{ forloop.index }}{% endfor %} {{ e.first_name }} {{ saved.title }}',
  );
  expect((await renderTemplate(t, data, opts)).text).toBe('Show 1 Jo Show');
});

test('nested capture escapes exactly once at the final output in both modes', async () => {
  const body =
    '{% capture n %}{{ recipient.first_name }}{% endcapture %}{% capture again %}{% echo n %}{% endcapture %}{{ again | raw }} {{ n }} {{ recipient.first_name }}';
  const data = person('A&B');
  const source = compile(body, body);
  expect(await renderTemplate(source, data, opts)).toEqual({
    subject: 'A&B A&B A&B',
    text: 'A\\&B A\\&B A\\&B',
    html: '<p>A&amp;B A&amp;B A&amp;B</p>\n',
  });
  const system = compileSystemTemplate(
    { subject: body, text: body, html: '<b>' + body + '</b>' },
    catalog,
  );
  expect(await renderTemplate(system, data, opts)).toEqual({
    subject: 'A&B A&B A&B',
    text: 'A&B A&B A&B',
    html: '<b>A&amp;B A&amp;B A&amp;B</b>',
  });
  const hostile = person('<script>alert(1)</script> [x](https://evil.example)');
  for (const template of [source, system]) {
    const { html } = await renderTemplate(template, hostile, opts);
    expect(html).not.toMatch(/<(script|a )/);
    expect(html).toContain('&lt;script&gt;');
  }
});

test('split handles a long interior run of ASCII whitespace within the render budget', async () => {
  const t = compile("{{ recipient.first_name | split: ' ' | join: ',' }}");
  const value = ' \t\nA' + ' '.repeat(100_000) + 'B\v\f\rC\u00a0D\t ';
  expect((await renderTemplate(t, person(value), opts)).text).toBe(
    'A,B,C\u00a0D',
  );
  expect((await renderTemplate(t, person(' \t\n '), opts)).text).toBe('');
  await expect(
    renderTemplate(t, person(' '.repeat(1_000_001)), opts),
  ).rejects.toMatchObject({ code: 'too_large' });
}, 1000);

test('split preserves literal delimiter and Unicode code point semantics', async () => {
  const literal = compile(
    "{{ recipient.first_name | split: '::' | join: ',' }}",
  );
  expect(
    (await renderTemplate(literal, person('::a::::b::::'), opts)).text,
  ).toBe(',a,,b');
  const unicode = compile("{{ recipient.first_name | split: '' | join: ',' }}");
  expect((await renderTemplate(unicode, person('a🎵b'), opts)).text).toBe(
    'a,🎵,b',
  );
});

test('namespaces and records must be resolved before output or echo', () => {
  expect(issues('{{ recipient }}')).toEqual([
    {
      code: 'unknown_field',
      path: 'recipient',
      part: 'body',
      line: 1,
      column: 4,
    },
  ]);
  expect(
    compileTemplate(
      { subject: '{% echo event %}', body: '' },
      CATALOGS.event_relative,
    ),
  ).toMatchObject({
    issues: [{ code: 'unknown_field', path: 'event', part: 'subject' }],
  });
  for (const body of [
    '{{ production.season }}',
    '{{ production.events }}',
    '{{ production.events[0] }}',
    '{% echo production.events | first %}',
    '{% assign item = production.events | last %}{{ item }}',
    '{% for e in production.events %}{% echo e %}{% endfor %}',
    '{% assign x = recipient %}{% echo x | raw %}',
    "{% assign x = recipient %}{{ x | default:'missing' }}",
    '{{ recipient | escape }}',
    '{{ recipient | url_encode }}',
    '{{ recipient | truncate }}',
    '{{ recipient | sort | first }}',
    '{{ recipient.first_name | split:recipient }}',
    '{{ production.events | join }}',
    '{% liquid\n assign x = recipient\n echo x\n%}',
    '{% capture n %}{{ production }}{% endcapture %}',
  ])
    expect(issues(body)[0]?.code, body).toBe('unknown_field');
});

test('namespace aliases and filtered lists remain usable in scalar output', async () => {
  const data = {
    ...person('Jo'),
    production: { events: [{ title: 'A' }, { title: 'B' }] },
  };
  const source =
    "{% assign x = recipient %}{{ x.first_name }} {{ x | size }} {{ production.events | size }} {% echo production.events | map:'title' | join:',' %} {{ production.events | map:'title' | first }}";
  expect((await renderTemplate(compile(source), data, opts)).text).toBe(
    'Jo 1 2 A,B A',
  );
});

test('filter arguments cannot stringify records or lists of records', () => {
  for (const [body, path] of [
    ["{{ '' | append:recipient }}", 'recipient'],
    ["{{ 'test' | replace:'test', recipient }}", 'recipient'],
    ["{{ 'test' | replace:production.season, 'x' }}", 'production.season'],
    ["{{ '' | append:production.events }}", 'production.events'],
    [
      "{% assign records = production.events %}{% echo 'x' | prepend:records %}",
      'records',
    ],
    ["{{ production.events | map:'title' | join:recipient }}", 'recipient'],
    [
      "{{ 'test' | truncatewords:1, production.events[0] }}",
      'production.events.0',
    ],
    ["{% for e in production.events %}{{ 'x' | remove:e }}{% endfor %}", 'e'],
  ] as const) {
    expect(issues(body), body).toMatchObject([{ code: 'unknown_field', path }]);
  }
});

test('split returns scalar items for indexing, iteration and string filters', async () => {
  const split = "{% assign names = recipient.first_name | split:' ' %}";
  const source =
    split +
    "{{ names[0] }} {% for n in names %}{{ n | upcase }} {% endfor %}{{ '' | append:names }}";
  expect(
    (await renderTemplate(compile(source), person('Jo Lee'), opts)).text,
  ).toBe('Jo JO LEE JoLee');
  expect(issues(split + '{{ names[0].secret }}')[0]?.code).toBe(
    'unknown_field',
  );
  expect(
    issues(split + '{% for n in names %}{{ n.secret }}{% endfor %}')[0]?.code,
  ).toBe('unknown_field');
  const fallback = compile(
    '{% assign x = nil | default: recipient %}{{ x.first_name }}',
  );
  expect((await renderTemplate(fallback, person('Jo'), opts)).text).toBe('Jo');
});

test('empty RSVP and location defaults render without masking missing fields', async () => {
  const t = compileTemplate(
    {
      subject: 'RSVP {{ recipient.rsvp | default:empty }}',
      body: 'Location [{{ event.location | default:nil }}]',
    },
    CATALOGS.event_relative,
  );
  if ('issues' in t) throw new Error('Invalid event template fixture');
  const data = (rsvp: string, location: string) => ({
    recipient: { rsvp },
    event: { location },
  });
  expect(await renderTemplate(t, data('yes', 'Studio'), opts)).toMatchObject({
    subject: 'RSVP yes',
    text: 'Location [Studio]',
  });
  expect(await renderTemplate(t, data('', ''), opts)).toMatchObject({
    subject: 'RSVP',
    text: 'Location []',
  });
  await expect(
    renderTemplate(t, { recipient: {}, event: { location: '' } }, opts),
  ).rejects.toMatchObject({
    code: 'unknown_field',
  });
});

test.each(['nil', 'null', 'blank', 'empty'])(
  '%s renders as empty text for output, echo and text filters',
  async (literal) => {
    const body =
      'A{{ ' +
      literal +
      ' }}B{% assign x = ' +
      literal +
      ' %}' +
      "{% echo x %}C{{ x | escape }}D{{ x | url_encode }}E{{ x | split:',' | size }}";
    expect((await renderTemplate(compile(body), {}, opts)).text).toBe('ABCDE0');
  },
);

test('default preserves only the selected catalog instant for date_local', async () => {
  const starts_at = '2026-03-08T07:30:00Z';
  const event = (call_at: string) => ({
    event: { starts_at, call_at, time_zone: 'UTC' },
  });
  const date = (fallback: string) => {
    const template = compileTemplate(
      {
        subject: 'Reminder',
        body:
          '{{ event.call_at | default: ' +
          fallback +
          " | date_local: 'time', event.time_zone }}",
      },
      CATALOGS.event_relative,
    );
    if ('issues' in template) throw new Error('Invalid event template fixture');
    return template;
  };
  const t = date('event.starts_at');
  expect(
    (await renderTemplate(t, event('2026-03-08T06:00:00Z'), opts)).text,
  ).toBe('6:00 AM');
  expect((await renderTemplate(t, event(''), opts)).text).toBe('7:30 AM');
  const literal = date("'2026-03-08T07:30:00Z'");
  await expect(renderTemplate(literal, event(''), opts)).rejects.toBeInstanceOf(
    TemplateRenderError,
  );
  expect((await renderTemplate(literal, event(starts_at), opts)).text).toBe(
    '7:30 AM',
  );
});

test('default keeps mapped instant lists available to indexing, first, last and loop aliases', async () => {
  const source =
    "{% assign starts = production.events | map:'starts_at' %}{% assign dates = nil | default:starts %}{{ dates[0] | date_local:'time' }} {{ dates | last | default:now | date_local:'time' }} {% for d in dates %}{{ d | default:now | date_local:'time' }} {% endfor %}";
  const data = {
    now: '2026-03-08T08:30:00Z',
    production: {
      events: [
        { starts_at: '2026-03-08T06:30:00Z' },
        { starts_at: '2026-03-08T07:30:00Z' },
      ],
    },
  };
  expect((await renderTemplate(compile(source), data, opts)).text).toBe(
    '1:30 AM 3:30 AM 1:30 AM 3:30 AM ',
  );
  const firstOrNow = compile(
    "{{ production.events | map:'starts_at' | first | default:now | date_local:'time' }}",
  );
  expect((await renderTemplate(firstOrNow, data, opts)).text).toBe('1:30 AM');
  expect(
    (
      await renderTemplate(
        firstOrNow,
        { ...data, production: { events: [] } },
        opts,
      )
    ).text,
  ).toBe('4:30 AM');
  expect(
    issues(
      "{% assign starts = production.events | map:'starts_at' %}{{ recipient | default:starts }}",
    )[0]?.code,
  ).toBe('unknown_field');
});

test('default preserves the primary record schema in either order', async () => {
  const data = {
    production: {
      first_event: { title: 'Summary' },
      events: [{ title: 'Detail', url: 'link' }],
    },
  };
  const summary =
    '{% assign event = production.first_event | default: production.events[0] %}';
  const detail =
    '{% assign event = production.events[0] | default: production.first_event %}';
  expect(issues(summary + '{{ event.url }}')).toMatchObject([
    { code: 'unknown_field', path: 'event.url' },
  ]);
  expect(
    (await renderTemplate(compile(summary + '{{ event.title }}'), data, opts))
      .text,
  ).toBe('Summary');
  expect(
    (await renderTemplate(compile(detail + '{{ event.url }}'), data, opts))
      .text,
  ).toBe('link');
  expect(
    issues(
      '{% assign event = production.events[0] | default: production.invalid %}',
    )[0]?.code,
  ).toBe('unknown_field');
});

test('default on a possibly empty selection allows only shared record paths', async () => {
  const data = {
    production: {
      first_event: { title: 'Summary' },
      events: [{ title: 'Detail', url: 'link' }],
    },
  };
  for (const which of ['first', 'last']) {
    const pick =
      "{% assign e = production.events | where:'title', recipient.first_name | " +
      which +
      ' | default: production.first_event | default: production.events[0] %}';
    const title = compile(pick + '{{ e.title }}');
    for (const [name, expected] of [
      ['Detail', 'Detail'],
      ['Missing', 'Summary'],
    ] as const)
      expect(
        (await renderTemplate(title, { ...data, ...person(name) }, opts)).text,
      ).toBe(expected);
    expect(issues(pick + '{{ e.url }}')[0]?.code).toBe('unknown_field');
  }
});

test('default handles empty, nonempty and ambiguous scalar and list inputs', async () => {
  const data = {
    ...person('Jo'),
    production: {
      events: [{ title: 'Show', url: 'link' }],
      first_event: { title: 'Summary' },
    },
  };
  for (const value of [
    "''",
    'nil',
    'null',
    'false',
    'blank',
    'empty',
    "'' | split:' '",
    "'' | split:' ' | first",
    'recipient | last',
    'nil | sort',
    "'' | sort | first",
    'false | sort | last',
  ]) {
    const t = compile(
      '{% assign e = ' +
        value +
        ' | default: production.first_event %}{{ e.title }}',
    );
    expect((await renderTemplate(t, data, opts)).text).toBe('Summary');
  }
  expect(
    (
      await renderTemplate(
        compile(
          "{{ 'Jo' | default:recipient }} {{ 0 | default:recipient }} {{ true | default: recipient }} {{ false | default:recipient, allow_false:true }}",
        ),
        data,
        opts,
      )
    ).text,
  ).toBe('Jo 0 true false');
  expect(
    (
      await renderTemplate(
        compile('{{ production.events | size | default:recipient }}'),
        data,
        opts,
      )
    ).text,
  ).toBe('1');
});

test('default on lists checks shared fields through indexing, loops and filters', async () => {
  const data = {
    production: {
      events: [{ title: 'Show', url: 'link' }],
      first_event: { title: 'Summary' },
    },
  };
  const alternatives =
    "{% assign summaries = production.first_event | sort %}{% assign events = production.events | where:'title',recipient.first_name | default: summaries %}";
  const shared = compile(
    alternatives +
      "{{ events[0].title }} {% for e in events %}{{ e.title }}{% endfor %} {{ events | sort:'title' | map:'title' | first }}",
  );
  for (const [name, expected] of [
    ['Show', 'Show'],
    ['Missing', 'Summary'],
  ] as const)
    expect(
      (await renderTemplate(shared, { ...data, ...person(name) }, opts)).text,
    ).toBe([expected, expected, expected].join(' '));
  for (const body of [
    alternatives + '{{ events[0].url }}',
    "{% assign e = '' | sort | default: production.first_event %}{{ e.title }}",
    '{% assign e = false | sort | default: production.first_event %}{{ e.title }}',
    "{{ nil | default:option:recipient | last | append:'!' }}",
    alternatives + "{{ events | map:'url' | first }}",
    "{% assign summaries = production.first_event | sort %}{% assign events = summaries | where:'title','Missing' | default:production.events %}{{ events[0].url }}",
    '{% assign e = recipient.first_name | default:production.first_event %}{{ e.title }}',
    '{% assign e = production.events | default:recipient | first %}{{ e.first_name }}',
    "{% assign a = production.events | map:'title' %}{{ a | default:production.events | first }}",
    "{% assign a = production.events | map:'title' %}{{ production.events | default:a | first }}",
  ])
    expect(issues(body)[0]?.code, body).toBe('unknown_field');
});

test.each([
  ['if recipient.first_name == "Jo"', 'endif'],
  ['unless recipient.first_name != "Jo"', 'endunless'],
  ['case recipient.first_name %}{% when "Jo"', 'endcase'],
])(
  'sibling branches of %s start from the same bindings',
  async (start, end) => {
    const prefix =
      '{% assign who = recipient %}{% ' +
      start +
      ' %}{% assign who = org %}{{ who.name }}{% else %}';
    const suffix = '{% ' + end + ' %}';
    const t = compile(prefix + '{{ who.first_name }}' + suffix);
    for (const [name, expected] of [
      ['Jo', 'Choir'],
      ['Lin', 'Lin'],
    ] as const)
      expect(
        (
          await renderTemplate(
            t,
            { ...person(name), org: { name: 'Choir' } },
            opts,
          )
        ).text,
      ).toBe(expected);
    expect(issues(prefix + '{{ who.name }}' + suffix)).toMatchObject([
      { code: 'unknown_field', path: 'who.name' },
    ]);
  },
);

test('conditional assignments retain only shared fields after the branches meet', async () => {
  const condition = '{% if recipient.first_name == "Jo" %}';
  const choose =
    condition +
    '{% assign e = production.first_event %}{% elsif recipient.first_name == "Lin" %}' +
    '{% assign e = production.performance %}{% else %}{% assign e = production.events[0] %}{% endif %}';
  const data = {
    production: {
      first_event: { title: 'First' },
      performance: { title: 'Concert' },
      events: [{ title: 'Event', url: 'page' }],
    },
  };
  const t = compile(choose + '{{ e.title }}');
  for (const [name, expected] of [
    ['Jo', 'First'],
    ['Lin', 'Concert'],
    ['Sam', 'Event'],
  ] as const)
    expect(
      (await renderTemplate(t, { ...data, ...person(name) }, opts)).text,
    ).toBe(expected);
  expect(issues(choose + '{{ e.url }}')[0]?.code).toBe('unknown_field');
  const partial =
    '{% assign who = recipient %}' +
    condition +
    '{% assign who = org %}{% endif %}';
  for (const field of ['who.name', 'who.first_name'])
    expect(issues(partial + '{{ ' + field + ' }}')[0]?.code).toBe(
      'unknown_field',
    );
  expect(
    issues(
      condition +
        '{% assign x = recipient %}{% else %}{% capture x %}Text{% endcapture %}{% endif %}{{ x }}',
    )[0]?.code,
  ).toBe('unknown_field');
});

test('loop else uses the incoming bindings and merges its assignments with the body', async () => {
  const choose =
    '{% assign who = recipient %}{% for e in production.events %}' +
    '{% assign who = e %}{% else %}{{ who.first_name }} {% assign who = production.first_event %}{% endfor %}';
  const t = compile(choose + '{{ who.title }}');
  for (const events of [[], [{ title: 'Show', url: 'page' }]]) {
    const data = {
      ...person('Lin'),
      production: { events, first_event: { title: 'Summary' } },
    };
    expect((await renderTemplate(t, data, opts)).text).toBe(
      events.length ? 'Show' : 'Lin Summary',
    );
  }
  expect(issues(choose + '{{ who.url }}')[0]?.code).toBe('unknown_field');
  expect(issues(choose.replace('who.first_name', 'who.url'))[0]?.code).toBe(
    'unknown_field',
  );
});

test.each(['break', 'continue'])(
  '%s skips sibling reads and preserves the exiting bindings',
  async (tag) => {
    const loop =
      '{% for e in production.events %}{% assign who = recipient %}' +
      '{% if e.title == "Show" %}{% assign who = org %}{% ' +
      tag +
      ' %}{% endif %}{{ who.first_name }}{% endfor %}';
    const t = compile(loop);
    for (const title of ['Show', 'Other']) {
      const data = {
        ...person('Lin'),
        org: { name: 'Choir' },
        production: { events: [{ title }] },
      };
      expect((await renderTemplate(t, data, opts)).text).toBe(
        title === 'Show' ? '' : 'Lin',
      );
    }
    expect(issues(loop + '{{ who.first_name }}')[0]?.code).toBe(
      'unknown_field',
    );
  },
);

test('matching when clauses see the previous matching assignments in order', async () => {
  const prefix =
    '{% assign x=recipient %}{% case 1 %}{% when 1 %}{% assign x=org %}{% when 1 %}';
  expect(issues(prefix + '{{ x.first_name }}{% endcase %}')).toMatchObject([
    { code: 'unknown_field', path: 'x.first_name' },
  ]);
  const constant = compile(prefix + '{{ x.name }}{% endcase %} {{ x.name }}');
  const data = { ...person('Jo'), org: { name: 'Choir' } };
  expect((await renderTemplate(constant, data, opts)).text).toBe('Choir Choir');
  const byName = compile(
    '{% assign x=recipient %}{% case recipient.first_name %}' +
      '{% when "Jo", "Lee" %}{% assign x=org %}{% when "Lin" %}{{ x.first_name }}' +
      "{% when 'Jo' %}{{ x.name }}{% else %}{{ x.first_name }}{% endcase %}",
  );
  for (const [name, expected] of [
    ['Jo', 'Choir'],
    ['Lin', 'Lin'],
    ['Sam', 'Sam'],
  ] as const)
    expect(
      (await renderTemplate(byName, { ...data, ...person(name) }, opts)).text,
    ).toBe(expected);
});

test('loop reads must work for the first and subsequent iterations', async () => {
  const initial = '{% assign prev = recipient %}';
  const body = '{{ prev.first_name }}{% assign prev = e %}';
  const loop = '{% for e in production.events %}';
  for (const source of [
    initial + loop + body + '{% endfor %}',
    initial + loop + body + '{% continue %}{% endfor %}',
    initial +
      '{% assign next = recipient %}' +
      loop +
      '{{ prev.first_name }}{% assign prev = next %}{% assign next = e %}{% endfor %}',
    initial +
      loop +
      '{% for nested in production.events %}{{ prev.first_name }}{% assign prev = nested %}{% endfor %}{% endfor %}',
  ])
    expect(issues(source), source).toMatchObject([
      { code: 'unknown_field', path: 'prev.first_name' },
    ]);
  const data = {
    ...person('Lin'),
    production: {
      first_event: { title: 'Start' },
      events: [{ title: 'A' }, { title: 'B' }],
    },
  };
  for (const once of [
    initial +
      '{% for e in production.events limit:1 %}' +
      body +
      '{% endfor %}',
    initial + loop + body + '{% break %}{% endfor %}',
  ])
    expect((await renderTemplate(compile(once), data, opts)).text).toBe('Lin');
  const compatible = compile(
    '{% assign prev=production.first_event %}' +
      loop +
      '{{ prev.title }} {% assign prev=e %}{% endfor %}{{ prev.title }}',
  );
  expect((await renderTemplate(compatible, data, opts)).text).toBe('Start A B');
});

test('size counts the ISO text of catalog instants without losing date provenance', async () => {
  const t = compile(
    "{% assign instant = now %}{{ now | size }} {{ now | append:'' | size }} {{ instant | size }} {{ instant | date_local:'time' }}",
  );
  expect(
    (await renderTemplate(t, { now: '2026-03-08T06:30:00Z' }, opts)).text,
  ).toBe('20 20 20 1:30 AM');
});

test('dynamic when values account for earlier matches without leaking writes into else', async () => {
  const source =
    '{% case recipient.first_name %}{% when org.name %}{% assign x=production.first_event %}' +
    '{% when production.name %}{% assign x=production.events[0] %}{% else %}{% assign x=production.performance %}{% endcase %}';
  const data = {
    ...person('Jo'),
    org: { name: 'Jo' },
    production: {
      name: 'Jo',
      first_event: { title: 'First' },
      events: [{ title: 'Last' }],
      performance: { title: 'Other' },
    },
  };
  const t = compile(source + '{{ x.title }}');
  expect((await renderTemplate(t, data, opts)).text).toBe('Last');
  expect(
    (await renderTemplate(t, { ...data, ...person('Lin') }, opts)).text,
  ).toBe('Other');
  const conflict =
    '{% assign x=recipient %}{% case recipient.first_name %}{% when org.name %}{% assign x=org %}{% when "Jo" %}{{ x.first_name }}{% endcase %}';
  expect(issues(conflict)[0]?.code).toBe('unknown_field');
});

test('nested loop analysis shares a bounded number of passes', () => {
  const loop = '{% for e in production.events %}';
  const end = '{% endfor %}';
  const nested = loop.repeat(30) + '{% assign prev=e %}' + end.repeat(30);
  expect(
    compile('{% assign prev=recipient %}' + nested + '{{ prev.title }}'),
  ).toBeDefined();
  const count = 110;
  const init = Array.from(
    { length: count },
    (_, i) => `{% assign x${String(i)}=recipient %}`,
  ).join('');
  const shift = Array.from(
    { length: count - 1 },
    (_, i) => `{% assign x${String(i)}=x${String(i + 1)} %}`,
  ).join('');
  expect(
    issues(
      init + loop + shift + `{% assign x${String(count - 1)}=e %}` + end,
    )[0]?.code,
  ).toBe('too_large');
});
