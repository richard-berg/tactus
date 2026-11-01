// The invariant-10 harness (ADR-017): plant a canary where a sensitive value would be, run the sink,
// and check that the canary appears nowhere in what the sink emitted. Each sink (logs, Sentry, mail,
// push) adds its own scenario; see README.md.
import { AssertionError } from 'node:assert';
import { randomBytes } from 'node:crypto';

const PREFIX = 'tactus-canary-';
const MAX_LENGTH = 40;
const SUFFIX_LENGTH = 9; // '-' and 8 hex digits
const issued = new Set<string>();

/** A unique stand-in for a sensitive value, such as `tactus-canary-private-note-1f3a9c2b`. Only `[a-z0-9-]`, at most 40 characters. */
export function canary(label: string): string {
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, MAX_LENGTH - PREFIX.length - SUFFIX_LENGTH)
      .replace(/^-+|-+$/g, '') || 'value';
  for (;;) {
    const value = `${PREFIX}${slug}-${randomBytes(4).toString('hex')}`;
    if (!issued.has(value)) {
      issued.add(value);
      return value;
    }
  }
}

const CONTEXT = 60;

/** Fails, naming each leaked canary with where it was found and the text around it. */
export function expectNoCanaries(
  output: unknown,
  canaries: Iterable<string>,
): void {
  const texts = collectText(output);
  const leaks: string[] = [];
  for (const value of canaries) {
    for (const { path, text } of texts) {
      const at = text.indexOf(value);
      if (at < 0) continue;
      const before = text.slice(Math.max(0, at - CONTEXT), at);
      const after = text.slice(at + value.length, at + value.length + CONTEXT);
      leaks.push(
        `${value} leaked at ${path}: ${JSON.stringify(`…${before}${value}${after}…`)}`,
      );
    }
  }
  if (leaks.length > 0) {
    throw new AssertionError({
      message: `Sensitive values leaked (invariant 10):\n${leaks.join('\n')}`,
    });
  }
}

interface Text {
  path: string;
  text: string;
}

/** Every string reachable from `value`, including non-enumerable properties such as an Error's `stack` and `cause`. */
function collectText(value: unknown): Text[] {
  const texts: Text[] = [];
  const seen = new Set<object>();
  const visit = (item: unknown, path: string): void => {
    if (typeof item === 'string') {
      texts.push({ path, text: item });
      return;
    }
    if (typeof item !== 'object' || item === null) {
      if (typeof item === 'bigint' || typeof item === 'number') {
        texts.push({ path, text: String(item) });
      }
      return;
    }
    if (seen.has(item)) return;
    seen.add(item);
    try {
      if (ArrayBuffer.isView(item)) {
        const bytes = Buffer.from(
          item.buffer,
          item.byteOffset,
          item.byteLength,
        );
        texts.push({ path, text: bytes.toString('latin1') });
        return;
      }
      if (item instanceof ArrayBuffer || item instanceof SharedArrayBuffer) {
        texts.push({ path, text: Buffer.from(item).toString('latin1') });
        return;
      }
      if (item instanceof Map) {
        for (const [key, entry] of item) {
          visit(key, `${path}<key>`);
          visit(entry, `${path}.get(${String(key)})`);
        }
        return;
      }
      if (item instanceof Set) {
        let index = 0;
        for (const entry of item) visit(entry, `${path}<${String(index++)}>`);
        return;
      }
      for (const key of Object.getOwnPropertyNames(item)) {
        texts.push({ path: `${path}<key>`, text: key });
        try {
          visit((item as Record<string, unknown>)[key], `${path}.${key}`);
        } catch {
          // A throwing getter has nothing to leak.
        }
      }
    } catch {
      // Neither does a hostile Proxy.
    }
  };
  visit(value, '$');
  return texts;
}

/** A logger `destination` that keeps what it receives. */
export function captureLogs(): {
  destination: { write(line: string): void };
  text(): string;
  records(): unknown[];
} {
  const lines: string[] = [];
  const text = () => lines.join('');
  return {
    destination: {
      write(line: string) {
        lines.push(line);
      },
    },
    text,
    records: () =>
      text()
        .split('\n')
        .filter((line) => line !== '')
        .map((line): unknown => JSON.parse(line)),
  };
}
