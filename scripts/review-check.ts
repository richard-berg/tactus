// The mechanical half of reviewing a cheap-model build (.claude/skills/review-builds, technical-design
// ADR-017): checks one commit against its issue's Agent brief, so the strong-model reviewer spends its
// time on the adversarial half. Each line is PASS or FLAG; a FLAG is something to look at, not
// necessarily a bug (a Docs line Prettier rewrapped is a FLAG; Contracts lines ignore whitespace and notes).
//   node scripts/review-check.ts <issue> <sha>
// Run it on the host after `git fetch origin`: it reads git and GitHub, and writes nothing.
import { execFileSync } from 'node:child_process';
import { isOperatorPath } from '../.pi/extensions/guard/rules.ts';

export interface Block {
  /** The fence's info string ("ts", "text", or ""). */
  lang: string;
  text: string;
  /** The bold label of the brief paragraph it sits in ("Contracts", "Docs", "Fixture edit"), or "". */
  section: string;
  /** The prose just before the fence, which says what the block is for ("replace", "with"). */
  lead: string;
}

export interface Change {
  /** git's name-status letter, with the similarity for a rename: "M", "A", "D", "R100", "R087". */
  status: string;
  path: string;
  /** A rename's or copy's old path. */
  from?: string | undefined;
}

export interface ReviewInput {
  issue: number;
  /** The issue body from `## Agent brief` on. */
  brief: string;
  /** The full commit message. */
  message: string;
  changes: readonly Change[];
  /** A changed file's text at the commit, or undefined when it was deleted. */
  contentAt: (path: string) => string | undefined;
  /** Files under specs/<issue>/ at the commit's parent. */
  specsBefore: readonly string[];
}

export interface Finding {
  ok: boolean;
  what: string;
}

/** The brief: the issue body from its `## Agent brief` heading on, or undefined when it has none. */
export function briefOf(body: string): string | undefined {
  const at = body.search(/^## Agent brief\b/m);
  return at < 0 ? undefined : body.slice(at).replace(/\r\n/g, '\n');
}

/** Every fenced block in a brief, with the paragraph label and the prose that introduce it. */
export function fencedBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let section = '';
  let prose: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const label = /^(?:- )?\*\*([^*]+?)\*\*/.exec(line)?.[1];
    if (label !== undefined) {
      section = label.replace(/[:.]$/, '').trim();
      prose = [];
    }
    const open = /^(\s*)(`{3,}|~{3,})\s*([\w-]*)/.exec(line);
    if (!open) {
      if (line.trim()) prose.push(line.trim());
      continue;
    }
    const indent = open[1] ?? '';
    const fence = open[2] ?? '```';
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j] ?? '';
      if (
        l.trim().startsWith(fence[0]?.repeat(fence.length) ?? fence) &&
        l.trim().replace(/[`~]/g, '') === ''
      )
        break;
      body.push(l.startsWith(indent) ? l.slice(indent.length) : l);
    }
    blocks.push({
      lang: open[3] ?? '',
      text: body.join('\n'),
      section,
      lead: prose.join(' ').slice(-200),
    });
    prose = [];
    i = j;
  }
  return blocks;
}

export type Expectation = 'present' | 'absent' | 'lines' | 'skip';

/** What a block's text should look like in the commit: added or kept, removed, copied line by line, or not checked. */
export function expectation(block: Block): Expectation {
  const section = block.section.toLowerCase();
  if (section.startsWith('contracts')) return 'lines';
  if (
    !/^(docs|files|fixture|golden|exact|edit)/.test(section) &&
    !/\b(replace|insert|delete)\b/i.test(block.lead)
  )
    return 'skip';
  if (
    /\b(replace|delete[^.]*|remove[^.]*)[\s:(),\w]*$/i.test(block.lead) &&
    !/\bwith\s*:?$/i.test(block.lead)
  )
    return 'absent';
  return 'present';
}

export interface BriefPaths {
  /** Paths the brief names in backticks, outside its "do not touch" line. */
  named: Set<string>;
  /** Paths and folders (ending in "/") on the brief's "do not touch" line. */
  forbidden: Set<string>;
}

/** Repo paths the brief names in backticks, split into the ones it allows and the ones it forbids. */
export function briefPaths(brief: string): BriefPaths {
  const named = new Set<string>();
  const forbidden = new Set<string>();
  for (const line of brief.split('\n')) {
    const into = /^\s*- do not touch\b/i.test(line) ? forbidden : named;
    for (const m of line.matchAll(/`([^`\s]+)`/g)) {
      const token = m[1] ?? '';
      if (
        /^[\w.-]+(\/[\w.*-]+)+\/?$/.test(token) ||
        /^[\w-]+\.(md|json|ts|yaml|yml)$/.test(token)
      )
        into.add(token);
    }
  }
  // `db:generate` writes a migration, its snapshot, and the journal under names the brief can't know.
  if (/\bdb:generate\b/.test(brief)) named.add('packages/db/migrations/');
  if (/\bgenerate:openapi\b/.test(brief)) named.add('packages/api-client/');
  return { named, forbidden };
}

/**
 * Whether `path` is one of `paths`: exactly, under a named folder ("packages/domain/", with or without its slash), or by a short
 * form a brief uses after a full path ("core/expand.ts" for "packages/engines/src/core/expand.ts").
 */
export function mentions(paths: ReadonlySet<string>, path: string): boolean {
  for (const p of paths) {
    if (
      p === path ||
      path.startsWith(p.endsWith('/') ? p : `${p}/`) ||
      path.endsWith(`/${p}`)
    )
      return true;
  }
  return false;
}

const normalize = (s: string) => s.replace(/\r\n/g, '\n');

/**
 * A Contracts line with its notes taken out: "" for a comment or TSDoc line, else the code before a trailing
 * `// …`. Notes explain a contract; the builder may reword them or move them into TSDoc.
 */
export function contractLine(line: string): string {
  const l = line.trim();
  if (/^(\/\/|\/\*|\*)/.test(l)) return '';
  return l.replace(/\s+\/\/\s.*$/, '');
}

/**
 * Code as Prettier can't change it: no whitespace, no trailing commas, no `async` before `function`. A Contracts
 * signature on one line matches the same signature Prettier wrapped.
 */
export function compact(code: string): string {
  return code
    .replace(/\basync\s+(?=function\b)/g, '')
    .replace(/\s+/g, '')
    .replace(/,(?=[)\]}>])/g, '');
}

/** Checks one commit against its brief. */
export function review(input: ReviewInput): Finding[] {
  const { issue, brief, message, changes, contentAt, specsBefore } = input;
  const findings: Finding[] = [];
  const flag = (ok: boolean, what: string) => findings.push({ ok, what });
  const { named, forbidden } = briefPaths(brief);
  const specDir = `specs/${String(issue)}/`;

  // Provided tests moved, unchanged.
  for (const spec of specsBefore) {
    const moved = changes.find((c) => c.from === spec);
    if (!moved)
      flag(
        false,
        `${spec} wasn't moved (it's still in specs/, or was deleted)`,
      );
    else if (moved.status !== 'R100')
      flag(
        false,
        `${spec} → ${moved.path} was edited while moving (${moved.status})`,
      );
    else flag(true, `${spec} → ${moved.path}, unchanged`);
  }

  // Only the brief's files.
  for (const c of changes) {
    if (c.from?.startsWith(specDir) === true && c.status === 'R100') continue;
    if (
      forbidden.has(c.path) ||
      (mentions(forbidden, c.path) && !named.has(c.path))
    )
      flag(false, `${c.status} ${c.path}: the brief says not to touch it`);
    else if (!mentions(named, c.path))
      flag(false, `${c.status} ${c.path}: not named in the brief`);
  }

  // Golden files: protected paths (AGENTS.md), and tests that existed before.
  for (const c of changes) {
    const golden =
      isOperatorPath(c.path) ||
      (/\.test\.tsx?$/.test(c.path) &&
        c.from?.startsWith(specDir) !== true &&
        c.status !== 'A');
    if (golden)
      flag(
        named.has(c.path),
        `golden ${c.status} ${c.path}${named.has(c.path) ? ' (named in the brief)' : ': NOT named'}`,
      );
  }

  // Exact text.
  const texts = changes.flatMap((c) => {
    const t = contentAt(c.path);
    return t === undefined ? [] : [{ path: c.path, text: normalize(t) }];
  });
  const where = (needle: string) =>
    texts.filter((t) => t.text.includes(needle)).map((t) => t.path);
  // A provided test moved unchanged holds what the spec wrote, so old text in it is no missed edit.
  const provided = new Set(
    changes
      .filter(
        (c) => c.from?.startsWith(specDir) === true && c.status === 'R100',
      )
      .map((c) => c.path),
  );
  const compactTexts = texts.map((t) => ({
    path: t.path,
    text: compact(t.text),
  }));
  const compactWhere = (line: string) =>
    compactTexts
      .filter((t) => t.text.includes(compact(line)))
      .map((t) => t.path);
  const replacements = fencedBlocks(brief)
    .filter((b) => expectation(b) !== 'absent')
    .map((b) => normalize(b.text));
  for (const block of fencedBlocks(brief)) {
    const kind = expectation(block);
    const text = normalize(block.text).replace(/\n+$/, '');
    if (kind === 'skip' || !text.trim()) continue;
    const head = text.split('\n')[0]?.trim().slice(0, 70) ?? '';
    if (kind === 'lines') {
      const missing = text
        .split('\n')
        // A Contracts signature ends in ";" where the implementation opens a body; a last parameter's "," is gone
        // from the file once compact() meets the ")" after it.
        .map((l) => contractLine(l).replace(/\s*[;{,]$/, ''))
        .filter((l) => l && compactWhere(l).length === 0);
      flag(
        missing.length === 0,
        missing.length === 0
          ? `Contracts block "${head}": every line is in the commit`
          : `Contracts block "${head}": ${String(missing.length)} line(s) not in any changed file (rewrapped, or changed?):\n${missing.map((l) => `      ${l}`).join('\n')}`,
      );
      continue;
    }
    const found =
      kind === 'present'
        ? where(text)
        : where(text).filter((path) => !provided.has(path));
    if (
      kind !== 'present' &&
      found.length > 0 &&
      replacements.some((r) => r.includes(text))
    ) {
      // A fix may append a line after its old text: then the old text stays, inside its replacement.
      flag(
        true,
        `${block.section} block "${head}" (old text) is kept inside its replacement`,
      );
      continue;
    }
    if (kind === 'present')
      flag(
        found.length > 0,
        found.length > 0
          ? `${block.section} block "${head}" is in ${found.join(', ')}`
          : `${block.section} block "${head}" is in no changed file`,
      );
    else
      flag(
        found.length === 0,
        found.length === 0
          ? `${block.section} block "${head}" (old text) is gone`
          : `${block.section} block "${head}" (old text) is still in ${found.join(', ')}`,
      );
  }

  // The commit message.
  const title = message.split('\n')[0] ?? '';
  flag(
    title.endsWith(`(#${String(issue)})`),
    `title ends with (#${String(issue)}): "${title}"`,
  );
  flag(
    new RegExp(`^Closes #${String(issue)}\\b`, 'm').test(message),
    `message says "Closes #${String(issue)}"`,
  );
  flag(
    /^Co-authored-by: Pi <noreply@pi\.dev>$/im.test(message),
    "Pi's Co-authored-by trailer",
  );
  // "Spec adaptations: none." is no adaptation.
  if (/^Spec adaptations:(?!\s*none\b)/im.test(message))
    flag(false, 'message has "Spec adaptations:": each one is a brief gap');
  return findings;
}

function run(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Every check of one commit against its issue's brief, and its CI run. Before merge (a PR's head, for
 * scripts/agent-merge.ts) the issue is still open, so its state isn't checked. Undefined when the issue has no brief.
 */
export function checkCommit(
  issue: number,
  shaArg: string,
  opts: { preMerge?: boolean } = {},
): Finding[] | undefined {
  const sha = run('git', ['rev-parse', shaArg]).trim();
  const body = run('gh', [
    'issue',
    'view',
    String(issue),
    '--json',
    'body',
    '--jq',
    '.body',
  ]);
  const brief = briefOf(body);
  if (brief === undefined) return undefined;
  const changes = run('git', ['show', '-M', '--name-status', '--format=', sha])
    .split('\n')
    .filter(Boolean)
    .map((line): Change => {
      const [status = '', a = '', b] = line.split('\t');
      return b === undefined
        ? { status, path: a }
        : { status, path: b, from: a };
    });
  const contentAt = (path: string) => {
    try {
      return run('git', ['show', `${sha}:${path}`]);
    } catch {
      return undefined;
    }
  };
  const specsBefore = run('git', [
    'ls-tree',
    '-r',
    '--name-only',
    `${sha}^`,
    `specs/${String(issue)}/`,
  ])
    .split('\n')
    .filter(Boolean);
  const message = run('git', ['log', '-1', '--format=%B', sha]);
  const findings = review({
    issue,
    brief,
    message,
    changes,
    contentAt,
    specsBefore,
  });

  // GitHub state: CI for this commit (not the newest run on main), the issue, and its Project status.
  try {
    const runs = JSON.parse(
      run('gh', [
        'run',
        'list',
        '--commit',
        sha,
        '--json',
        'databaseId,status,conclusion,workflowName',
      ]),
    ) as {
      databaseId: number;
      status: string;
      conclusion: string;
      workflowName: string;
    }[];
    if (runs.length === 0)
      findings.push({ ok: false, what: `no CI run for ${sha.slice(0, 7)}` });
    for (const r of runs)
      findings.push({
        ok: r.conclusion === 'success',
        what: `CI ${r.workflowName} run ${String(r.databaseId)}: ${r.status} ${r.conclusion}`,
      });
    if (opts.preMerge === true) return findings;
    const state = JSON.parse(
      run('gh', [
        'issue',
        'view',
        String(issue),
        '--json',
        'state,projectItems',
      ]),
    ) as {
      state: string;
      projectItems?: { status?: { name?: string } }[];
    };
    const status =
      state.projectItems?.map((p) => p.status?.name ?? '?').join(', ') ?? '?';
    findings.push({
      ok: state.state === 'CLOSED' && status === 'Done',
      what: `#${String(issue)} is ${state.state}, Project status ${status}`,
    });
  } catch (error) {
    findings.push({
      ok: false,
      what: `couldn't read GitHub state: ${String(error)}`,
    });
  }
  return findings;
}

function main(): number {
  const [issueArg, shaArg] = process.argv.slice(2);
  const issue = Number(issueArg);
  if (!Number.isInteger(issue) || shaArg === undefined) {
    process.stderr.write('usage: node scripts/review-check.ts <issue> <sha>\n');
    return 2;
  }
  const findings = checkCommit(issue, shaArg);
  if (findings === undefined) {
    process.stderr.write(`#${String(issue)} has no Agent brief\n`);
    return 1;
  }
  for (const f of findings)
    process.stdout.write(`${f.ok ? 'PASS' : 'FLAG'}  ${f.what}\n`);
  const flags = findings.filter((f) => !f.ok).length;
  process.stdout.write(
    `${String(flags)} flag(s), ${String(findings.length - flags)} pass(es)\n`,
  );
  return 0;
}

if (import.meta.main) process.exitCode = main();
