import { IsoDate, MondayBoard } from '@tactus/domain';
import { z } from 'zod';

// Only variables carry runtime values. Reuse the same static fragment for
// the board's first page and the root-level continuation query.
const itemFields = `fragment ItemFields on Item {
  id name group { id }
  column_values {
    id type text
    ... on StatusValue { index label }
    ... on CheckboxValue { checked }
    ... on EmailValue { email }
    ... on DateValue { date time }
  }
}`;

export const queries = {
  Check: `query Check($ws: ID!) {
    complexity { after reset_in_x_seconds }
    me { id }
    workspaces(ids: [$ws]) { id }
  }`,
  Boards: `query Boards($ws: [ID!], $page: Int!) {
    complexity { after reset_in_x_seconds }
    boards(workspace_ids: $ws, state: all, limit: 50, page: $page) {
      id name state board_kind items_count
      groups { id title position }
      columns { id title type settings_str }
    }
  }`,
  Items: `query Items($board: [ID!], $limit: Int!) {
    complexity { after reset_in_x_seconds }
    boards(ids: $board, state: all) {
      items_page(limit: $limit) { cursor items { ...ItemFields } }
    }
  }
  ${itemFields}`,
  MoreItems: `query MoreItems($cursor: String!, $limit: Int!) {
    complexity { after reset_in_x_seconds }
    next_items_page(cursor: $cursor, limit: $limit) { cursor items { ...ItemFields } }
  }
  ${itemFields}`,
};

const id = MondayBoard.shape.boardId;
const key = z.string().min(1);
const board = z.object({
  id,
  // Regex matching is confined to short board titles.
  name: key.max(512),
  state: MondayBoard.shape.state,
  board_kind: key,
  items_count: z.int().nonnegative().nullable(),
  groups: z.array(z.object({ id: key, title: z.string(), position: key })),
  columns: z.array(
    z.object({
      id: key,
      title: z.string(),
      type: key,
      settings_str: z.string(),
    }),
  ),
});
export type Board = z.infer<typeof board>;

const value = z
  .object({
    id: key,
    type: key,
    text: z.string().nullable(),
    index: z.int().nonnegative().nullable().optional(),
    label: z.string().nullable().optional(),
    checked: z.boolean().nullable().optional(),
    email: z.string().nullable().optional(),
    date: z
      .union([IsoDate, z.literal('')])
      .nullable()
      .optional(),
    time: z
      .union([z.iso.time(), z.literal('')])
      .nullable()
      .optional(),
  })
  .refine((v) => {
    switch (v.type) {
      case 'status':
        return v.index !== undefined && v.label !== undefined;
      case 'checkbox':
        return v.checked !== undefined;
      case 'email':
        return v.email !== undefined;
      case 'date':
        return v.date !== undefined && v.time !== undefined;
      default:
        return true;
    }
  });
export type Value = z.infer<typeof value>;

const item = z.object({
  id,
  name: key,
  group: z.object({ id: key }),
  column_values: z.array(value),
});
export type Item = z.infer<typeof item>;

const page = z.object({
  cursor: key.nullable(),
  items: z.array(item).max(200),
});
export const complexity = z.object({
  after: z.int(),
  reset_in_x_seconds: z.int().nonnegative(),
});

export const results = {
  Check: z.object({
    complexity,
    me: z.object({ id }),
    workspaces: z.tuple([z.object({ id })]),
  }),
  Boards: z.object({ complexity, boards: z.array(board).max(50) }),
  Items: z.object({
    complexity,
    boards: z.tuple([z.object({ items_page: page })]),
  }),
  MoreItems: z.object({ complexity, next_items_page: page }),
};
