import { MondayConfig, MondayCredentials, MondayRecords } from '@tactus/domain';
import {
  defineConnector,
  ImportError,
  type SnapshotWriter,
} from '@tactus/import';
import { checkSignal, client, type Context } from './client.ts';
import { readBoard } from './records.ts';

type Writer = SnapshotWriter<typeof MondayRecords>;

// Never propagate upstream messages, transport errors, JSON fragments,
// credentials or raw abort reasons across the connector boundary.
async function guarded(ctx: Context, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    checkSignal(ctx);
    if (error instanceof ImportError)
      throw new ImportError(error.code, { retryable: error.retryable });
    throw new ImportError('unexpected_response');
  }
}

async function checkWorkspace(query: ReturnType<typeof client>, ws: string) {
  const { workspaces } = await query('Check', { ws });
  if (workspaces[0].id !== ws) throw new ImportError('unexpected_response');
}

function check(ctx: Context) {
  return guarded(ctx, () =>
    checkWorkspace(client(ctx), ctx.config.workspaceId),
  );
}

// Never copy a reflected personal token into a snapshot or request body.
// The only objects inspected are projected records with fixed depth.
function rejectReflectedToken(value: unknown, token: string): void {
  if (typeof value === 'string' && value.includes(token))
    throw new ImportError('unexpected_response');
  if (value !== null && typeof value === 'object') {
    for (const entry of Object.values(value))
      rejectReflectedToken(entry, token);
  }
}

function fetchMonday(ctx: Context, out: Writer) {
  return guarded(ctx, async () => {
    const config = MondayConfig.parse(ctx.config);
    const query = client(ctx);
    const boardIds = new Set<string>();
    // Both item kinds use the source-wide monday.item external identity.
    const itemIds = new Set<string>();
    let done = 0;
    for (let page = 1; ; page++) {
      const { boards } = await query('Boards', {
        ws: [config.workspaceId],
        page,
      });
      // Monday can return an empty list for an unknown workspace, too.
      if (page === 1 && boards.length === 0)
        await checkWorkspace(query, config.workspaceId);
      for (const raw of boards) {
        if (boardIds.has(raw.id)) throw new ImportError('unexpected_response');
        boardIds.add(raw.id);
        const { board, readItem } = readBoard(raw, config);
        if (board.role !== 'other') {
          rejectReflectedToken(raw.id, ctx.credentials.token);
          const initial = await query('Items', { board: [raw.id], limit: 200 });
          let items = initial.boards[0].items_page;
          const cursors = new Set<string>();
          for (let count = 1; ; count++) {
            for (const item of items.items) {
              checkSignal(ctx);
              if (itemIds.has(item.id))
                throw new ImportError('unexpected_response');
              itemIds.add(item.id);
              const { kind, record } = readItem(item);
              rejectReflectedToken(record, ctx.credentials.token);
              await out.write(kind, record);
            }
            done += items.items.length;
            ctx.progress({ phase: 'monday.items', done });
            if (items.cursor === null) break;
            if (count >= 100 || cursors.has(items.cursor))
              throw new ImportError('unexpected_response');
            rejectReflectedToken(items.cursor, ctx.credentials.token);
            cursors.add(items.cursor);
            items = (
              await query('MoreItems', { cursor: items.cursor, limit: 200 })
            ).next_items_page;
          }
        }
        // Include labels seen on items but missing from column settings.
        checkSignal(ctx);
        rejectReflectedToken(board, ctx.credentials.token);
        await out.write('monday.board', board);
      }
      if (boards.length < 50) return;
    }
  });
}

export const mondayConnector = defineConnector({
  kind: 'monday',
  configSchema: MondayConfig,
  credentialsSchema: MondayCredentials,
  records: MondayRecords,
  check,
  fetch: fetchMonday,
});
