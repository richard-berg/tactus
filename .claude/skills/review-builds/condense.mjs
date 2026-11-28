// Condenses a Pi session log (JSONL) into a readable transcript for reviewing a cheap-model build:
// a summary (model, cost, cache-hit rate, operator turns and how long each waited, tool errors, guard
// refusals), then every message in order with long tool output trimmed.
//   node .claude/skills/review-builds/condense.mjs <session.jsonl> [max chars per tool result, default 1500]
import { readFileSync } from 'node:fs';

const [path, maxArg] = process.argv.slice(2);
if (!path) {
  process.stderr.write(
    'usage: node condense.mjs <session.jsonl> [max chars per tool result]\n',
  );
  process.exit(2);
}
const max = Number(maxArg ?? 1500);
const entries = readFileSync(path, 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));
// Temporal, not Date (ADR-025): milliseconds since the epoch for a log timestamp.
const ms = (ts) => Temporal.Instant.from(ts).epochMilliseconds;
const t0 = entries[0]?.timestamp ? ms(entries[0].timestamp) : 0;
const at = (e) => `[${Math.round((ms(e.timestamp) - t0) / 1000)}s]`;
const trim = (s, n) =>
  s.length > n ? `${s.slice(0, n)} …[+${s.length - n} chars]` : s;
const text = (content) =>
  typeof content === 'string'
    ? content
    : (content ?? []).map((c) => c.text ?? '').join('');

const models = new Set();
const usage = {
  input: 0,
  cacheRead: 0,
  output: 0,
  cost: 0,
  calls: 0,
  misses: [],
};
const operator = [];
const errors = [];
const refusals = [];
const lines = [];
let lastAssistant;

for (const e of entries) {
  if (e.type === 'model_change') models.add(`${e.provider}/${e.modelId}`);
  if (e.type !== 'message') continue;
  const m = e.message;
  if (m.role === 'user') {
    const waited = lastAssistant
      ? Math.round((ms(e.timestamp) - lastAssistant) / 1000)
      : 0;
    const body = text(m.content);
    operator.push(
      `${at(e)} after ${waited}s: ${trim(body.replace(/\s+/g, ' '), 160)}`,
    );
    lines.push(`${at(e)} OPERATOR:\n${trim(body, 8000)}`);
  } else if (m.role === 'assistant') {
    lastAssistant = ms(e.timestamp);
    if (m.usage) {
      usage.calls++;
      usage.input += m.usage.input ?? 0;
      usage.cacheRead += m.usage.cacheRead ?? 0;
      usage.output += m.usage.output ?? 0;
      usage.cost += m.usage.cost?.total ?? 0;
      if (usage.calls > 1 && !m.usage.cacheRead)
        usage.misses.push(`${at(e)} ${m.usage.input} uncached`);
    }
    for (const c of m.content ?? []) {
      if (c.type === 'text') lines.push(`${at(e)} BUILDER: ${c.text}`);
      else if (c.type === 'thinking')
        lines.push(`${at(e)} THINKING: ${trim(c.thinking ?? '', 2000)}`);
      else if (c.type === 'toolCall')
        lines.push(
          `${at(e)} CALL ${c.name}: ${trim(JSON.stringify(c.arguments), max)}`,
        );
    }
  } else if (m.role === 'toolResult') {
    const body = text(m.content);
    if (m.isError)
      errors.push(
        `${at(e)} ${m.toolName}: ${trim(body.replace(/\s+/g, ' '), 200)}`,
      );
    if (/^Refused `|is operator-owned|The operator declined/m.test(body))
      refusals.push(`${at(e)} ${trim(body.replace(/\s+/g, ' '), 200)}`);
    lines.push(
      `${at(e)} RESULT${m.isError ? ' (ERROR)' : ''}: ${trim(body, max)}`,
    );
  }
}

const hit =
  usage.input + usage.cacheRead
    ? usage.cacheRead / (usage.input + usage.cacheRead)
    : 0;
const list = (xs) =>
  xs.length ? xs.map((x) => `  - ${x}`).join('\n') : '  (none)';
process.stdout.write(
  [
    `# Pi session ${entries[0]?.id ?? '?'} (${entries[0]?.cwd ?? '?'})`,
    `model: ${[...models].join(', ') || '?'}`,
    `calls: ${usage.calls}; cost $${usage.cost.toFixed(4)}; input ${usage.input} uncached + ${usage.cacheRead} cached (hit ${(hit * 100).toFixed(1)}%); output ${usage.output}`,
    `cache misses after the first call:\n${list(usage.misses)}`,
    `operator turns (with the time since the builder's last message):\n${list(operator)}`,
    `tool errors:\n${list(errors)}`,
    `guard refusals and asks:\n${list(refusals)}`,
    '',
    ...lines,
  ].join('\n\n') + '\n',
);
