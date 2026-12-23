// Lets the guard approve a protected edit without asking when the brief already gave its exact text
// (ADR-020). The operator approved the brief's text before it landed, so asking again
// for the same bytes only cost waiting time (#17 and #39 waited 49 minutes on such prompts). Kept pure
// so scripts/guard-rules.test.ts can pin it; index.ts loads the brief and calls approveFromBrief().
//
// An edit is approved only when all of these hold; anything else falls back to asking the operator:
//   - the path is one a brief may give exact text for (BRIEF_EDITABLE), and the brief names it in full;
//   - each replaced text is a whole fenced block of the brief;
//   - each new text is a whole block, an approved block inserted before or after the replaced one
//     ("directly after the line …, insert …"), or empty (a deleted block);
//   - a whole-file write is to a file not yet on origin/main, and its content is one block;
//   - a shell command is a lone `git mv specs/<n>/… <target>` that the brief's Files list names.

export interface BriefCall {
  toolName: string;
  /** Repo-relative, forward slashes. */
  path?: string | undefined;
  /** edit: Pi's current input shape. */
  edits?: readonly { oldText?: unknown; newText?: unknown }[] | undefined;
  /** edit: the older single-replacement shape. */
  oldText?: unknown;
  newText?: unknown;
  /** write */
  content?: unknown;
  /** bash, powershell */
  command?: string | undefined;
}

/**
 * Protected paths a brief may give exact text for. The harness, the gates, dependencies, licenses, and
 * the format (canonical.ts, schema.ts) always ask: a brief can't vouch for changes to its own checks.
 */
const BRIEF_EDITABLE = [/^docs\//, /^\.agents\/skills\//];

const normalize = (s: string) => s.replace(/\r\n/g, '\n').replace(/\n+$/, '');

/** The brief: an issue body from its `## Agent brief` heading on, or undefined when there is none. */
export function briefOf(body: string): string | undefined {
  const at = body.search(/^## Agent brief\b/m);
  return at < 0 ? undefined : body.slice(at).replace(/\r\n/g, '\n');
}

/** The text of every fenced block in a brief (a longer fence may hold shorter ones), without indentation. */
export function briefBlocks(brief: string): string[] {
  const lines = brief.replace(/\r\n/g, '\n').split('\n');
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)(`{3,}|~{3,})/.exec(lines[i] ?? '');
    if (!open) continue;
    const indent = open[1] ?? '';
    const fence = open[2] ?? '```';
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const t = (lines[j] ?? '').trim();
      if (t.length >= fence.length && t === (fence[0] ?? '`').repeat(t.length))
        break;
      const l = lines[j] ?? '';
      body.push(l.startsWith(indent) ? l.slice(indent.length) : l);
    }
    blocks.push(normalize(body.join('\n')));
    i = j;
  }
  return blocks.filter((b) => b.trim() !== '');
}

/** Repo paths the brief names in full, in backticks. */
function namedPaths(brief: string): Set<string> {
  return new Set(
    [...brief.matchAll(/`([\w.-]+(?:\/[\w.-]+)+)`/g)].map((m) => m[1] ?? ''),
  );
}

function editPairs(
  call: BriefCall,
): { oldText: string; newText: string }[] | undefined {
  const raw =
    call.edits ??
    (call.oldText === undefined
      ? []
      : [{ oldText: call.oldText, newText: call.newText }]);
  const pairs: { oldText: string; newText: string }[] = [];
  for (const e of raw) {
    if (typeof e.oldText !== 'string' || typeof e.newText !== 'string')
      return undefined;
    pairs.push({ oldText: e.oldText, newText: e.newText });
  }
  return pairs.length > 0 ? pairs : undefined;
}

/**
 * Why the brief already approves this call (a line for the operator's notice), or undefined when the
 * guard must ask as usual. `isLanded(path)` says whether the file exists on origin/main.
 */
export function approveFromBrief(
  call: BriefCall,
  brief: string,
  isLanded: (path: string) => boolean,
): string | undefined {
  const blocks = new Set(briefBlocks(brief));
  const named = namedPaths(brief);

  if (
    (call.toolName === 'bash' || call.toolName === 'powershell') &&
    call.command !== undefined
  ) {
    const mv = /^\s*git\s+mv\s+(specs\/\d+\/[\w.-]+)\s+([\w./-]+)\s*$/.exec(
      call.command,
    );
    if (!mv) return undefined;
    const [, from = '', to = ''] = mv;
    const moveLine = brief
      .split('\n')
      .find((l) => /^\s*- move:/.test(l) && l.includes(`\`${from}\``));
    if (
      moveLine?.includes(`\`${to}\``) !== true ||
      !BRIEF_EDITABLE.some((p) => p.test(to))
    )
      return undefined;
    return `the brief's Files list moves ${from} to ${to}`;
  }

  const path = call.path;
  if (
    path === undefined ||
    !named.has(path) ||
    !BRIEF_EDITABLE.some((p) => p.test(path))
  )
    return undefined;

  if (call.toolName === 'write') {
    if (
      typeof call.content !== 'string' ||
      isLanded(path) ||
      !blocks.has(normalize(call.content))
    )
      return undefined;
    return `${path}: the whole file is a block of the brief`;
  }

  if (call.toolName !== 'edit') return undefined;
  const pairs = editPairs(call);
  if (!pairs) return undefined;
  for (const { oldText, newText } of pairs) {
    const old = normalize(oldText);
    const neu = normalize(newText);
    if (!blocks.has(old)) return undefined;
    const ok =
      neu === '' ||
      blocks.has(neu) ||
      (neu.startsWith(`${old}\n`) && blocks.has(neu.slice(old.length + 1))) ||
      (neu.endsWith(`\n${old}`) && blocks.has(neu.slice(0, -old.length - 1)));
    if (!ok) return undefined;
  }
  return `${path}: ${String(pairs.length)} edit(s), each the brief's exact text`;
}
