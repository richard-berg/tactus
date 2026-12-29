import { schema, type DbExecutor } from '@tactus/db';
import { and, eq } from 'drizzle-orm';

const { section } = schema;

/** Depth first, with a section's direct members before its children. */
export async function orderedSections(
  tx: DbExecutor,
  orgId: string,
  ensembleId: string,
) {
  const definitions = await tx
    .select({
      sectionId: section.id,
      parent: section.parentSectionId,
      name: section.name,
      abbreviation: section.abbreviation,
      color: section.color,
    })
    .from(section)
    .where(and(eq(section.orgId, orgId), eq(section.ensembleId, ensembleId)))
    .orderBy(section.sortOrder, section.id);
  const children = Map.groupBy(definitions, (row) => row.parent);
  const ordered: typeof definitions = [];
  function visit(parent: string | null) {
    for (const child of children.get(parent) ?? []) {
      ordered.push(child);
      visit(child.sectionId);
    }
  }
  visit(null);
  return ordered;
}
