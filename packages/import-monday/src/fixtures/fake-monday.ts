import { type Clock } from '@tactus/clock';
import type { GuardedHttp } from '@tactus/import';
import { Hono } from 'hono';
import { z } from 'zod';
import { queries, type Board, type Item } from '../protocol.ts';

export interface FakeBoard extends Omit<Board, 'items_count'> {
  items: Item[];
}

export interface FakeMondayScenario {
  workspaceId: string;
  boards: FakeBoard[];
}

const id = z.string().regex(/^\d{1,20}$/);
const request = z.discriminatedUnion('operationName', [
  z.strictObject({
    operationName: z.literal('Check'),
    query: z.literal(queries.Check),
    variables: z.strictObject({ ws: id }),
  }),
  z.strictObject({
    operationName: z.literal('Boards'),
    query: z.literal(queries.Boards),
    variables: z.strictObject({ ws: z.tuple([id]), page: z.int().positive() }),
  }),
  z.strictObject({
    operationName: z.literal('Items'),
    query: z.literal(queries.Items),
    variables: z.strictObject({ board: z.tuple([id]), limit: z.literal(200) }),
  }),
  z.strictObject({
    operationName: z.literal('MoreItems'),
    query: z.literal(queries.MoreItems),
    variables: z.strictObject({
      cursor: z.string().min(1),
      limit: z.literal(200),
    }),
  }),
]);

export type Call = z.output<typeof request> & {
  url: string;
  method: string;
  headers: Headers;
  at: number;
};

export interface FakeOptions {
  token: string;
  clock: Clock;
  failures?: (Response | 'network' | undefined)[];
  endlessPages?: boolean;
  cursorPrefix?: string;
  budget?: number;
  cost?: number;
  resetSeconds?: number;
}

/** In-memory Hono endpoint. Only this instance owns the opaque cursor map,
 * counters and failure script. No listening socket or network fallback. */
export function fakeMonday(scenario: FakeMondayScenario, options: FakeOptions) {
  const calls: Call[] = [];
  const cursors = new Map<string, { board: FakeBoard; offset: number }>();
  const budget = options.budget ?? 5_000_000;
  const window = (options.resetSeconds ?? 60) * 1000;
  let remaining = budget;
  let reset = options.clock.now().epochMilliseconds + window;
  function page(board: FakeBoard, offset: number, limit: number) {
    const next = offset + limit;
    const cursor =
      options.endlessPages || next < board.items.length
        ? (options.cursorPrefix ?? 'opaque-') + String(calls.length)
        : null;
    if (cursor) cursors.set(cursor, { board, offset: next });
    return { cursor, items: board.items.slice(offset, next) };
  }
  const app = new Hono();
  app.post('/v2', async (c) => {
    const input = request.safeParse(await c.req.json<unknown>());
    if (!input.success) return c.body(null, 400);
    const { url, headers, method } = c.req.raw;
    const at = options.clock.now().epochMilliseconds;
    const call = { ...input.data, url, headers, method, at };
    calls.push(call);
    if (headers.get('authorization') !== options.token)
      return c.body(null, 401);
    const failure = options.failures?.[calls.length - 1];
    if (failure === 'network') return c.body(null, 503);
    if (failure) return failure;
    if (at >= reset) {
      remaining = budget;
      reset = at + window;
    }
    remaining -= options.cost ?? 1000;
    const complexity = {
      after: remaining,
      reset_in_x_seconds: Math.ceil((reset - at) / 1000),
    };
    const reply = (data: object) =>
      Response.json({ data: { complexity, ...data } });
    switch (call.operationName) {
      case 'Check':
        return reply({
          me: { id: '900001' },
          workspaces:
            call.variables.ws === scenario.workspaceId
              ? [{ id: scenario.workspaceId }]
              : [],
        });
      case 'Boards': {
        if (call.variables.ws[0] !== scenario.workspaceId)
          return reply({ boards: [] });
        const end = call.variables.page * 50;
        return reply({
          boards: scenario.boards
            .slice(end - 50, end)
            .map(({ items, ...board }) => ({
              ...board,
              items_count: items.length,
            })),
        });
      }
      case 'Items': {
        const board = scenario.boards.find(
          (b) => b.id === call.variables.board[0],
        );
        return reply({
          boards: board
            ? [{ items_page: page(board, 0, call.variables.limit) }]
            : [],
        });
      }
      case 'MoreItems': {
        const { cursor, limit } = call.variables;
        const pending = cursors.get(cursor);
        if (!pending) return c.body(null, 400);
        cursors.delete(cursor);
        return reply({
          next_items_page: page(pending.board, pending.offset, limit),
        });
      }
    }
  });

  const http: GuardedHttp = {
    async fetch(input, init) {
      if (
        String(input) !== 'https://api.monday.com/v2' ||
        init?.redirect !== 'error' ||
        typeof init.body !== 'string'
      ) {
        return new Response(null, { status: 400 });
      }
      const response = await app.request(String(input), {
        ...init,
        body: init.body,
      });
      if (options.failures?.[calls.length - 1] === 'network')
        throw new TypeError('Synthetic network failure');
      return response;
    },
  };
  return { http, calls };
}
