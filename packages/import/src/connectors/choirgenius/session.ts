import { Temporal } from '@tactus/clock';
import { ChoirGeniusConfig, ChoirGeniusCredentials } from '@tactus/domain';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import type { z } from 'zod';
import type { ConnectorContext } from '../../framework/connector.ts';
import { ImportError } from '../../framework/import-error.ts';
import { parseReportForm, type Report } from './parser.ts';

type Context = ConnectorContext<
  z.output<typeof ChoirGeniusConfig>,
  z.output<typeof ChoirGeniusCredentials>
>;

export type ChoirGeniusSessionContext = Pick<
  Context,
  'config' | 'credentials' | 'http' | 'signal' | 'sleep'
> & {
  clock: Pick<Context['clock'], 'now'>;
};

/**
 * The caller owns DataTables parameters, account parsing and validation.
 * Both operations return bounded, decoded response bodies.
 * The session is valid only inside withChoirGeniusSession().
 */
export interface ChoirGeniusSession {
  accounts(fields: URLSearchParams): Promise<string>;
  vocabulary(
    name?: 'label' | 'subgroup' | 'voice_part' | 'event_type',
  ): Promise<string>;
  reportTypes(report: Report): Promise<ReadonlyMap<string, string>>;
  exportGrid(
    report: Report,
    typeId: string,
    start: string,
    end: string,
  ): Promise<string>;
  profile(uid: string): Promise<string>;
}

const REPORTS = {
  attendance: '/report/attendance_grid_report',
  forecast: '/report/attendance_grid_forecast_report',
};
const LOGIN = '/user/login';
const LOGOUT = '/user/logout';
const ACCOUNTS = '/g4datatables_ajax_data_router';
const SESSION_COOKIE = /^S?SESS[0-9a-f]+$/;
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/;
const MAX_BYTES = 8 * 1024 * 1024;
const INTERVAL_MS = 500;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

type Operation = 'login-form' | 'login' | 'data' | 'logout';

interface Reply {
  status: number;
  text: string;
  location: URL | undefined;
  sessionSet: boolean;
  retryAfter: string | null;
}

function unexpected(): ImportError {
  return new ImportError('unexpected_response');
}

function cancelled(): ImportError {
  return new ImportError('cancelled');
}

export function checkSignal(signal: AbortSignal): void {
  if (signal.aborted) throw cancelled();
}

function safeError(error: unknown): ImportError {
  if (error instanceof ImportError) {
    return new ImportError(error.code, { retryable: error.retryable });
  }
  return unexpected();
}

/**
 * GuardedHttp deliberately exposes no concrete transport error type.
 * Recognize the supplied guard codes without retaining the original error.
 */
function transportError(error: unknown): ImportError {
  if (error instanceof ImportError) return safeError(error);

  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined;

  switch (code) {
    case 'invalid_url':
    case 'blocked_scheme':
    case 'credentials_in_url':
    case 'blocked_host':
    case 'blocked_address':
    case 'redirect_not_allowed':
    case 'too_many_redirects':
      return new ImportError('blocked_address');

    case 'response_too_large':
      return new ImportError('too_large');

    case 'timeout':
      // The worker may retry in a fresh session. Never replay this request here.
      return new ImportError('timeout', { retryable: true });

    case 'connect_failed':
    case 'dns_failure':
      return new ImportError('unreachable', { retryable: true });

    default:
      return error instanceof TypeError
        ? new ImportError('unreachable', { retryable: true })
        : unexpected();
  }
}

/** Resolve relative redirects against the actual request URL. */
function pinnedUrl(value: string, request: URL, origin: string): URL {
  let url: URL;

  try {
    url = new URL(value, request);
  } catch {
    throw unexpected();
  }

  if (url.origin !== origin || url.username !== '' || url.password !== '') {
    throw unexpected();
  }

  return url;
}

function isLoginUrl(url: URL): boolean {
  return url.pathname.replace(/\/+$/, '') === LOGIN;
}

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

function* elements(root: Node): Generator<Element> {
  const pending: Node[] = [root];

  while (pending.length > 0) {
    const node = pending.pop();
    if (node === undefined) continue;

    if ('tagName' in node) yield node;

    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i -= 1) {
        const child = node.childNodes[i];
        if (child !== undefined) pending.push(child);
      }
    }
  }
}

function attribute(element: Element, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

/**
 * Only the captured Drupal login form contributes hidden fields.
 * Never use the document's action, base URL or credential field values.
 */
function loginForm(html: string): URLSearchParams | undefined {
  const document = parse(html);

  for (const form of elements(document)) {
    if (form.tagName !== 'form') continue;

    const fields = new URLSearchParams();
    let username = false;
    let password = false;
    for (const input of elements(form)) {
      if (input.tagName !== 'input') continue;
      const type = attribute(input, 'type')?.toLowerCase() ?? 'text';
      if (
        attribute(input, 'name') === 'name' &&
        (type === 'text' || type === 'email')
      )
        username = true;
      if (attribute(input, 'name') === 'pass' && type === 'password')
        password = true;
      if (type !== 'hidden') continue;

      const name = attribute(input, 'name');
      if (name !== 'form_id' && name !== 'form_build_id') continue;

      fields.set(name, attribute(input, 'value') ?? '');
    }

    if (
      attribute(form, 'id') === 'user-login' ||
      fields.get('form_id') === 'user_login'
    ) {
      if (
        !username ||
        !password ||
        fields.get('form_id') !== 'user_login' ||
        !fields.get('form_build_id')
      )
        throw new ImportError('auth_failed');
      return fields;
    }
  }

  return undefined;
}

function containsLoginForm(text: string): boolean {
  return text.trimStart().startsWith('<') && loginForm(text) !== undefined;
}

/** Parse the standard HTTP-date format without reading the system clock. */
function httpDate(value: string): number | undefined {
  const match =
    /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT$/.exec(
      value,
    );

  if (match === null) return undefined;

  const [, day, month, year, time] = match;
  if (!day || !month || !year || !time) return undefined;

  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const index = months.indexOf(month);
  if (index < 0) return undefined;

  try {
    const numericMonth = String(index + 1).padStart(2, '0');
    return Temporal.Instant.from(`${year}-${numericMonth}-${day}T${time}Z`)
      .epochMilliseconds;
  } catch {
    return undefined;
  }
}

function retryDelay(value: string | null, now: number): number {
  if (value === null) return 1_000;

  const trimmed = value.trim();

  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed), 60) * 1_000;
  }

  const deadline = httpDate(trimmed);
  if (deadline === undefined) return 1_000;

  return Math.max(0, Math.min(deadline - now, 60_000));
}

interface Cookie {
  value: string;
  expires: number | undefined;
}

/** One jar per invocation, permanently bound to one HTTPS hostname. */
class CookieJar {
  private readonly cookies = new Map<string, Cookie>();
  private readonly host: string;

  constructor(host: string) {
    this.host = host;
  }

  clear(): void {
    this.cookies.clear();
  }

  header(now: number): string {
    const pairs: string[] = [];

    for (const [name, cookie] of this.cookies) {
      if (cookie.expires !== undefined && cookie.expires <= now) {
        this.cookies.delete(name);
        continue;
      }

      pairs.push(`${name}=${cookie.value}`);
    }

    return pairs.join('; ');
  }

  receive(headers: Headers, now: number): boolean {
    const sessions = new Set<string>();

    for (const line of headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';');
      if (pair === undefined) continue;

      const separator = pair.indexOf('=');
      if (separator <= 0) continue;

      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();

      if (!COOKIE_NAME.test(name) || !COOKIE_VALUE.test(value)) continue;

      let accepted = true;
      let maxAge: number | undefined;
      let expires: number | undefined;

      for (const attribute of attributes) {
        const equal = attribute.indexOf('=');
        const key = (equal < 0 ? attribute : attribute.slice(0, equal))
          .trim()
          .toLowerCase();
        const argument = equal < 0 ? '' : attribute.slice(equal + 1).trim();

        if (key === 'domain') {
          const domain = argument.replace(/^\./, '').toLowerCase();
          if (domain !== this.host) accepted = false;
        }

        if (key === 'max-age' && /^-?\d+$/.test(argument)) {
          maxAge = Number(argument);
        }

        if (key === 'expires') expires = httpDate(argument);
      }

      if (!accepted) continue;

      if (maxAge !== undefined) expires = now + maxAge * 1_000;

      if (value === '' || (expires !== undefined && expires <= now)) {
        this.cookies.delete(name);
        sessions.delete(name);
        continue;
      }

      this.cookies.set(name, { value, expires });
      if (SESSION_COOKIE.test(name)) sessions.add(name);
    }

    // A pre-existing session cookie cannot establish login success.
    return sessions.size > 0;
  }
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Disposal must not replace the request's result.
  }
}

async function readBody(
  response: Response,
  signal: AbortSignal,
  limit: number,
): Promise<string> {
  if (Number(response.headers.get('content-length')) > limit) {
    await discard(response);
    throw new ImportError('too_large');
  }

  if (response.body === null) return '';

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts: string[] = [];

  let bytes = 0;
  let complete = false;

  try {
    for (;;) {
      checkSignal(signal);

      const chunk = await reader.read();
      checkSignal(signal);

      if (chunk.done) {
        complete = true;
        break;
      }

      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new ImportError('too_large');

      try {
        parts.push(decoder.decode(chunk.value, { stream: true }));
      } catch {
        throw unexpected();
      }
    }

    try {
      parts.push(decoder.decode());
    } catch {
      throw unexpected();
    }

    return parts.join('');
  } finally {
    if (!complete) {
      try {
        await reader.cancel();
      } catch {
        // Preserve the original failure.
      }
    }

    reader.releaseLock();
  }
}

/**
 * The injected scheduler owns time. Abort races only the wait, never a
 * transport operation that might still be using the session's cookie jar.
 */
async function wait(ctx: ChoirGeniusSessionContext, ms: number): Promise<void> {
  checkSignal(ctx.signal);
  if (ms <= 0) return;

  let abort = () => {};

  const interrupted = new Promise<never>((_resolve, reject) => {
    abort = () => {
      reject(cancelled());
    };
    ctx.signal.addEventListener('abort', abort, { once: true });
  });

  try {
    await Promise.race([ctx.sleep(ms), interrupted]);
    checkSignal(ctx.signal);
  } finally {
    ctx.signal.removeEventListener('abort', abort);
  }
}

class Session {
  private readonly ctx: ChoirGeniusSessionContext;
  private readonly forms = new Map<
    Report,
    ReturnType<typeof parseReportForm>
  >();
  private readonly jar: CookieJar;
  private readonly origin: string;
  private lastStart: number | undefined;
  private renewed = false;
  private authenticated = false;
  private closed = false;
  private tail: Promise<void> = Promise.resolve();

  constructor(ctx: ChoirGeniusSessionContext) {
    this.ctx = ctx;
    const config = ChoirGeniusConfig.safeParse(ctx.config);
    if (!config.success) throw new ImportError('blocked_address');

    const credentials = ChoirGeniusCredentials.safeParse(ctx.credentials);
    if (!credentials.success) throw new ImportError('auth_failed');

    if (!URL.canParse(config.data.baseUrl))
      throw new ImportError('blocked_address');
    const base = new URL(config.data.baseUrl);
    this.origin = base.origin;
    this.jar = new CookieJar(base.hostname);
  }

  private now(): number {
    return this.ctx.clock.now().epochMilliseconds;
  }

  private async pace(): Promise<void> {
    checkSignal(this.ctx.signal);

    if (this.lastStart !== undefined) {
      const remaining = this.lastStart + INTERVAL_MS - this.now();
      await wait(this.ctx, remaining);
    }

    checkSignal(this.ctx.signal);
    this.lastStart = this.now();
  }

  private async attempt(
    operation: Operation,
    path: string,
    body: string | undefined,
  ): Promise<Reply> {
    const url = pinnedUrl(path, new URL(this.origin), this.origin);

    await this.pace();

    const headers = new Headers();
    const cookie = this.jar.header(this.now());

    if (cookie !== '') headers.set('cookie', cookie);

    if (body !== undefined) {
      headers.set('content-type', 'application/x-www-form-urlencoded');
    }

    // The guarded client configured by #126 owns the fixed User-Agent.
    let response: Response;

    try {
      response = await this.ctx.http.fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        redirect: 'manual',
        signal: this.ctx.signal,
        ...(body === undefined ? {} : { body }),
      });
    } catch (error) {
      checkSignal(this.ctx.signal);
      throw transportError(error);
    }

    let consumed = false;

    try {
      checkSignal(this.ctx.signal);

      // In-memory Response instances may have an empty URL.
      if (response.redirected) throw unexpected();

      if (response.url !== '') {
        pinnedUrl(response.url, url, this.origin);
      }

      const rawLocation = response.headers.get('location');
      const location =
        REDIRECTS.has(response.status) &&
        rawLocation !== null &&
        rawLocation.trim() !== ''
          ? pinnedUrl(rawLocation, url, this.origin)
          : undefined;

      const sessionSet = this.jar.receive(response.headers, this.now());

      let text = '';

      if (response.ok && (operation === 'data' || operation === 'login-form')) {
        consumed = true;

        try {
          const grid =
            body !== undefined && Object.values(REPORTS).includes(path);
          text = await readBody(
            response,
            this.ctx.signal,
            grid ? 32 * 1024 * 1024 : MAX_BYTES,
          );
        } catch (error) {
          checkSignal(this.ctx.signal);
          throw transportError(error);
        }
      }

      return {
        status: response.status,
        text,
        location,
        sessionSet,
        retryAfter: response.headers.get('retry-after'),
      };
    } finally {
      if (!consumed) await discard(response);
    }
  }

  private async request(
    operation: Operation,
    path: string,
    body?: string,
  ): Promise<Reply> {
    let transientFailures = 0;
    let rateLimited = false;

    for (;;) {
      checkSignal(this.ctx.signal);

      let reply: Reply;

      try {
        reply = await this.attempt(operation, path, body);
      } catch (error) {
        checkSignal(this.ctx.signal);

        if (
          operation === 'login' ||
          operation === 'logout' ||
          !(error instanceof ImportError) ||
          error.code !== 'unreachable' ||
          transientFailures >= 2
        ) {
          throw safeError(error);
        }

        await wait(this.ctx, transientFailures === 0 ? 1_000 : 4_000);
        transientFailures += 1;
        continue;
      }

      // Never replay a credential POST, including an ambiguous failure.
      // Logout is a single best-effort request.
      if (operation === 'login' || operation === 'logout') return reply;

      if ([502, 503, 504].includes(reply.status)) {
        if (transientFailures >= 2) {
          throw new ImportError('unreachable', { retryable: true });
        }

        await wait(this.ctx, transientFailures === 0 ? 1_000 : 4_000);
        transientFailures += 1;
        continue;
      }

      if (reply.status === 429) {
        if (rateLimited) {
          throw new ImportError('rate_limited', { retryable: true });
        }

        rateLimited = true;
        await wait(this.ctx, retryDelay(reply.retryAfter, this.now()));
        continue;
      }

      return reply;
    }
  }

  async login(): Promise<void> {
    this.authenticated = false;

    const page = await this.request('login-form', LOGIN);

    if (page.status !== 200) throw new ImportError('auth_failed');

    const fields = loginForm(page.text);

    if (
      fields === undefined ||
      fields.get('form_id') !== 'user_login' ||
      !fields.get('form_build_id')
    ) {
      throw new ImportError('auth_failed');
    }

    fields.set('name', this.ctx.credentials.username);
    fields.set('pass', this.ctx.credentials.password);
    fields.set('form_id', 'user_login');

    const reply = await this.request('login', LOGIN, fields.toString());

    if (
      !REDIRECTS.has(reply.status) ||
      reply.location === undefined ||
      isLoginUrl(reply.location) ||
      !reply.sessionSet
    ) {
      throw new ImportError('auth_failed');
    }

    checkSignal(this.ctx.signal);
    this.authenticated = true;
  }

  private async form(report: Report) {
    const current = this.forms.get(report);
    if (current) return current;
    const parsed = parseReportForm(await this.data(REPORTS[report]), report);
    this.forms.set(report, parsed);
    return parsed;
  }

  private async data(
    path: string,
    body?: string | (() => Promise<string>),
  ): Promise<string> {
    for (;;) {
      checkSignal(this.ctx.signal);

      if (!this.authenticated) throw new ImportError('auth_failed');

      const reply = await this.request(
        'data',
        path,
        typeof body === 'function' ? await body() : body,
      );

      const expired =
        (reply.location !== undefined && isLoginUrl(reply.location)) ||
        (reply.status === 200 && containsLoginForm(reply.text));

      if (expired) {
        this.authenticated = false;

        if (this.renewed) throw new ImportError('auth_failed');

        this.renewed = true;
        this.jar.clear();
        this.forms.clear();
        await this.login();
        continue;
      }

      if (reply.status !== 200) throw unexpected();

      checkSignal(this.ctx.signal);
      return reply.text;
    }
  }

  /**
   * Serialize complete logical operations, including body consumption,
   * backoff and renewal. Concurrent callers cannot race a re-login.
   */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(unexpected());

    const result = this.tail.then(work).catch((error: unknown) => {
      checkSignal(this.ctx.signal);
      throw safeError(error);
    });

    this.tail = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  }

  api(): ChoirGeniusSession {
    return {
      reportTypes: (report) =>
        this.enqueue(async () => (await this.form(report)).types),
      exportGrid: (report, typeId, start, end) =>
        this.enqueue(() =>
          // Rebuild the POST after reauthentication with fresh hidden fields.
          this.data(REPORTS[report], async () => {
            const { hidden, types } = await this.form(report);
            if (!types.has(typeId)) throw unexpected();
            const fields = new URLSearchParams(hidden);
            fields.set('sets[]', 'g4account::public::public');
            fields.set('show_all_events', '1');
            fields.set('event_type[]', typeId);
            fields.set('range_start[date]', start);
            fields.set('range_end[date]', end);
            fields.set('export', 'Export');
            return fields.toString();
          }),
        ),
      vocabulary: (name) =>
        this.enqueue(() =>
          this.data(
            name === undefined
              ? '/settings/vocabs'
              : '/settings/vocabs/' + name,
          ),
        ),
      accounts: (fields) => {
        // Snapshot mutable caller input before entering the queue.
        const body = fields.toString();
        return this.enqueue(() => this.data(ACCOUNTS, body));
      },

      profile: (uid) =>
        this.enqueue(async () => {
          if (!/^\d+$/.test(uid)) throw unexpected();
          return this.data(`/user/${uid}`);
        }),
    };
  }

  async close(): Promise<void> {
    this.closed = true;

    try {
      await this.tail;

      // An aborted run must not start another outbound request.
      if (!this.ctx.signal.aborted) {
        await this.request('logout', LOGOUT);
      }
    } catch {
      // Logout never replaces the callback's result or failure.
    } finally {
      this.authenticated = false;
      this.jar.clear();
    }
  }
}

/**
 * check(ctx):
 *   await withChoirGeniusSession(ctx, async () => undefined)
 *
 * fetch(ctx, out):
 *   await withChoirGeniusSession(ctx, async (session) => {
 *     // Caller owns paging, profile parsing and snapshot writes.
 *   })
 *
 * The guarded client should also enforce decoded-body limits of 32 MiB for CSV and 8 MiB otherwise.
 * This adapter independently enforces it for injected implementations.
 */
export async function withChoirGeniusSession<T>(
  ctx: ChoirGeniusSessionContext,
  work: (session: ChoirGeniusSession) => Promise<T>,
): Promise<T> {
  checkSignal(ctx.signal);

  const session = new Session(ctx);

  try {
    await session.login();
    const result = await work(session.api());
    checkSignal(ctx.signal);
    return result;
  } catch (error) {
    checkSignal(ctx.signal);
    throw safeError(error);
  } finally {
    await session.close();
  }
}
