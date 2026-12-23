// Static checks on the container image (ADR-021, #24): text parsing only, no Docker. The CI `image` job
// proves the hardening properties on the built image.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const dockerfile = readFileSync('Dockerfile', 'utf8');
const ignored = readFileSync('.dockerignore', 'utf8')
  .split(/\r?\n/)
  .map((line) => line.trim());
const grype = readFileSync('.grype.yaml', 'utf8');
const nodeMajor = readFileSync('.nvmrc', 'utf8').trim().split('.')[0] ?? '';
const { packageManager } = JSON.parse(readFileSync('package.json', 'utf8')) as {
  packageManager: string;
};

interface Instruction {
  name: string;
  args: string;
}

/** The instructions in file order, with comments dropped and continued lines joined. */
function instructions(text: string): Instruction[] {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((line) => /^\s*([A-Za-z]+)\s+(.*?)\s*$/.exec(line))
    .filter((match) => match !== null)
    .map(([, name, args]) => ({
      name: (name ?? '').toUpperCase(),
      args: args ?? '',
    }));
}

const all = instructions(dockerfile);
const stages = all.reduce<Instruction[][]>((list, instruction) => {
  if (instruction.name === 'FROM') list.push([instruction]);
  else list.at(-1)?.push(instruction);
  return list;
}, []);

function image(stage: Instruction[] | undefined): string {
  return stage?.[0]?.args.split(/\s+/)[0] ?? '';
}

function stageNamed(name: string): Instruction[] | undefined {
  return stages.find((s) =>
    new RegExp(`\\sAS\\s+${name}$`).test(s[0]?.args ?? ''),
  );
}

const final = stages.at(-1) ?? [];

function only(stage: Instruction[], name: string): string[] {
  return stage.filter((i) => i.name === name).map((i) => i.args);
}

test('every FROM is pinned by digest', () => {
  expect(stages.length).toBeGreaterThanOrEqual(3);
  for (const stage of stages)
    expect(image(stage)).toMatch(/@sha256:[0-9a-f]{64}$/);
});

test("the build and runtime images follow .nvmrc's major on Debian 13", () => {
  const node = new RegExp(
    `^node:${nodeMajor}\\.\\d+\\.\\d+-trixie-slim@sha256:`,
  );
  expect(image(stageNamed('build'))).toMatch(node);
  expect(image(stageNamed('prod'))).toMatch(node);
  expect(image(final)).toMatch(
    new RegExp(
      `^gcr\\.io/distroless/nodejs${nodeMajor}-debian13:nonroot@sha256:`,
    ),
  );
});

test("pnpm is installed at packageManager's exact version, without scripts", () => {
  const installs = only(all, 'RUN').filter((run) =>
    /\bnpm (install|i|add)\b/.test(run),
  );
  expect(installs.length).toBeGreaterThan(0);
  for (const run of installs) {
    expect(run).toContain(
      `npm install --global --ignore-scripts ${packageManager}`,
    );
  }
  expect(dockerfile).not.toMatch(/corepack (enable|prepare)|pnpm@latest/);
});

test('the runtime stage is non-root, runs the API, and adds only root-owned files', () => {
  expect(only(final, 'USER')).toEqual(['65532:65532']);
  expect(only(final, 'CMD')).toEqual([
    '["--import", "./apps/api/dist/instrument.js", "apps/api/dist/main.js"]',
  ]);
  expect(only(final, 'ENTRYPOINT')).toEqual([]);
  expect(only(final, 'RUN')).toEqual([]);
  expect(only(final, 'ADD')).toEqual([]);
  expect(only(final, 'WORKDIR')).toEqual(['/app']);
  expect(only(final, 'ENV')).toEqual(['NODE_ENV=production']);
  expect(only(final, 'EXPOSE')).toEqual(['8080']);
  expect(only(final, 'COPY')).toEqual(['--from=prod /out /app']);
});

// A WORKDIR that creates the folder gives it to the base image's user (65532), who could then replace its files.
test('the runtime stage copies /app before WORKDIR, so root owns the folder', () => {
  const names = final.map((i) => i.name);
  expect(names.indexOf('COPY')).toBeLessThan(names.indexOf('WORKDIR'));
});

test('no ADD from a URL, and no build argument or variable that could hold a secret', () => {
  for (const args of only(all, 'ADD')) expect(args).not.toMatch(/:\/\/|git@/);
  for (const { name, args } of all) {
    if (name !== 'ARG' && name !== 'ENV') continue;
    const names = args.includes('=')
      ? [...args.matchAll(/(?:^|\s)([A-Za-z_]\w*)=/g)].map((m) => m[1] ?? '')
      : [args.split(/\s+/)[0] ?? ''];
    for (const variable of names)
      expect(variable).not.toMatch(/TOKEN|SECRET|PASSWORD|KEY/i);
  }
});

// pnpm needs every workspace manifest before `install --frozen-lockfile`; a new package needs a COPY line.
test('both install stages copy every workspace manifest', () => {
  const manifests = ['apps', 'packages', 'tooling']
    .flatMap((dir) => readdirSync(dir).map((name) => `${dir}/${name}`))
    .filter((dir) => existsSync(`${dir}/package.json`))
    .map((dir) => `${dir}/package.json`);
  for (const name of ['build', 'prod']) {
    const copied = only(stageNamed(name) ?? [], 'COPY').map(
      (args) => args.split(/\s+/)[0],
    );
    expect(copied, name).toEqual(expect.arrayContaining(manifests));
  }
});

test.each([
  '**/node_modules',
  '**/dist',
  '**/coverage',
  '**/.turbo',
  '.git',
  '.github',
  '**/*.tsbuildinfo',
  '.env*',
  '**/.env*',
  '**/*.log',
  'docs/',
])('.dockerignore keeps %s out of the build context', (entry) => {
  expect(ignored).toContain(entry);
});

/** Whether a `YYYY-MM-DD` string names a real calendar day. */
function isDate(text: string): boolean {
  const [year = 0, month = 0, day = 0] = text.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= (days[month - 1] ?? 0);
}

interface Exception {
  vulnerability: string;
  name: string;
  type: string;
}

interface PolicyRule {
  fixState: string;
  type: string;
}

interface IgnoreConfig {
  policy: PolicyRule[];
  exceptions: Exception[];
}

/** The `ignore` entries of a Grype config. Throws on any entry that isn't the documented shape. */
function ignoreConfig(yaml: string): IgnoreConfig {
  const lines = yaml.split(/\r?\n/);
  const starts = lines.flatMap((line, i) => (/^ignore:/.test(line) ? [i] : []));
  const [start, ...more] = starts;
  if (start === undefined || more.length > 0)
    throw new Error('want exactly one ignore key');
  const head = lines[start] ?? '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^[^\s#-]/.test(line));
  const block = (end < 0 ? rest : rest.slice(0, end)).filter(
    (line) => line.trim() !== '',
  );
  if (/^ignore:\s*\[\s*\]\s*$/.test(head)) {
    if (block.some((line) => !line.trim().startsWith('#')))
      throw new Error('entries under an empty list');
    return { policy: [], exceptions: [] };
  }
  if (!/^ignore:\s*$/.test(head))
    throw new Error('ignore must be a block list');

  const result: IgnoreConfig = { policy: [], exceptions: [] };
  const text = block.join('\n');
  // The one operator-approved rule ignores Debian's wont-fix findings, and only for deb packages.
  const policy =
    /^(?: {2}#.*\n)* {2}- fix-state: (\S+)\n {4}package:\n {6}type: (\S+)(?:\n {4}reason: \S.*)?(?:\n|$)/;
  // Grype reads a package name as a regular expression, so `.` and `+` are escaped and nothing else is allowed.
  const entry =
    /^ {2}# reason: \S.*\n {2}# approved-by: operator\n {2}# review-by: (\d{4}-\d{2}-\d{2})\n {2}- vulnerability: ((?:CVE|GHSA)-[\w-]+)\n {4}package:\n {6}name: ((?:[\w@/-]|\\[.+])+)\n {6}type: ([\w-]+)(?:\n|$)/;
  let remaining = text;
  while (remaining !== '') {
    const policyMatch = policy.exec(remaining);
    if (policyMatch) {
      const [, fixState = '', type = ''] = policyMatch;
      if (fixState !== 'wont-fix' || type !== 'deb')
        throw new Error('the policy rule ignores only deb wont-fix findings');
      if (result.policy.length > 0) throw new Error('duplicate policy rule');
      result.policy.push({ fixState, type });
      remaining = remaining.slice(policyMatch[0].length);
      continue;
    }
    const match = entry.exec(remaining);
    if (!match) throw new Error('an entry is not in the documented shape');
    const [whole, date = '', vulnerability = '', name = '', type = ''] = match;
    if (!isDate(date)) throw new Error('review-by is not a date');
    result.exceptions.push({ vulnerability, name, type });
    remaining = remaining.slice(whole.length);
  }
  return result;
}

test('Grype fails on every High-or-above finding, fixable or not', () => {
  expect(grype).toMatch(/^fail-on-severity: high$/m);
  expect(grype).toMatch(/^only-fixed: false$/m);
  const keys = [...grype.matchAll(/^([\w-]+):/gm)].map((m) => m[1]);
  expect(keys).toEqual(['fail-on-severity', 'only-fixed', 'ignore']);
});

test('Grype ignores wont-fix findings for deb packages only, never npm', () => {
  expect(ignoreConfig(grype)).toEqual({
    policy: [{ fixState: 'wont-fix', type: 'deb' }],
    exceptions: [],
  });
});

test('every Grype exception names one vulnerability and one package, with its three comment lines', () => {
  expect(() => ignoreConfig(grype)).not.toThrow();
});

const POLICY = [
  '  # Debian will not fix this package.',
  '  - fix-state: wont-fix',
  '    package:',
  '      type: deb',
  '    reason: "Debian marks the base-image package won\'t-fix"',
];
const ENTRY = [
  '  # reason: no fix is published',
  '  # approved-by: operator',
  '  # review-by: 2027-01-31',
  '  - vulnerability: CVE-2026-0001',
  '    package:',
  '      name: libexample1',
  '      type: deb',
];
const config = (entry: string[]) => ['ignore:', ...entry, ''].join('\n');

test('the check accepts the deb wont-fix policy rule and documented exceptions', () => {
  expect(ignoreConfig(config(POLICY)).policy).toHaveLength(1);
  expect(ignoreConfig(config([...POLICY, ...ENTRY])).exceptions).toHaveLength(
    1,
  );
  expect(ignoreConfig(config([...ENTRY, ...ENTRY])).exceptions).toHaveLength(2);
  const escaped = ENTRY.map((l) =>
    l.replace('libexample1', String.raw`libstdc\+\+6`),
  );
  expect(ignoreConfig(config(escaped)).exceptions).toHaveLength(1);
  expect(ignoreConfig('ignore: []\n')).toEqual({ policy: [], exceptions: [] });
});

test.each<[string, string[]]>([
  ['an npm package', POLICY.map((l) => l.replace('type: deb', 'type: npm'))],
  ['an apk package', POLICY.map((l) => l.replace('type: deb', 'type: apk'))],
  ['a missing package type', POLICY.filter((l) => !l.includes('type:'))],
  [
    'a different fix state',
    POLICY.map((l) => l.replace('wont-fix', 'not-fixed')),
  ],
  [
    'a package name restriction',
    [...POLICY.slice(0, 4), '      name: libexample1', ...POLICY.slice(4)],
  ],
  [
    'a vulnerability-specific rule',
    [POLICY[0] ?? '', '  - vulnerability: CVE-2026-0001', ...POLICY.slice(1)],
  ],
  ['a duplicate policy rule', [...POLICY, ...POLICY.slice(1)]],
])('the deb wont-fix policy rule rejects %s', (_case, entry) => {
  expect(() => ignoreConfig(config(entry))).toThrow();
});

test.each<[string, string[]]>([
  ['no reason', ENTRY.slice(1)],
  ['no approval', ENTRY.filter((l) => !l.includes('approved-by'))],
  ['a malformed date', ENTRY.map((l) => l.replace('2027-01-31', 'soon'))],
  ['an impossible date', ENTRY.map((l) => l.replace('01-31', '02-31'))],
  ['no package', ENTRY.slice(0, 4)],
  ['no package type', ENTRY.slice(0, -1)],
  ['a wildcard package', ENTRY.map((l) => l.replace('libexample1', '"*"'))],
  [
    'a pattern that matches many packages',
    ENTRY.map((l) => l.replace('libexample1', 'lib.*')),
  ],
  [
    'an unescaped plus',
    ENTRY.map((l) => l.replace('libexample1', 'libstdc++6')),
  ],
  [
    'a severity-wide ignore',
    ENTRY.map((l) =>
      l.replace('vulnerability: CVE-2026-0001', 'severity: high'),
    ),
  ],
  ['a second key', [...ENTRY, '    fix-state: not-fixed']],
  ['an undocumented entry', [...ENTRY, ...ENTRY.slice(3)]],
])('the exception check rejects %s', (_case, entry) => {
  expect(() => ignoreConfig(config(entry))).toThrow();
});
