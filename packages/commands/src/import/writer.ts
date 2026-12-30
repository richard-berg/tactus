import { ExternalKey } from '@tactus/domain';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import type { CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';

export interface EntityWriter<I> {
  op: string;
  entityType: string;
  input: z.ZodType<I>;
  natural?: boolean;
  /** A natural writer can opt in only if it never changes external bindings. */
  preservesExternalRefs?: boolean;

  write(
    tx: CommandTx,
    ctx: HandlerContext,
    args: {
      existingId: string | undefined;
      input: I;
      refs: Record<string, string>;
    },
  ): Promise<{
    id: string;
    outcome: 'created' | 'updated' | 'unchanged';
  }>;
}

export interface PlannedWrite {
  op: string;
  key: ExternalKey | null;
  aliases?: ExternalKey[];
  input: unknown;
  refs?: Record<string, ExternalKey>;
}

export function commitConflict(): never {
  throw new CommandRejected('commit_conflict', { status: 409 });
}

const WriterResult = z.strictObject({
  id: z.uuid(),
  outcome: z.enum(['created', 'updated', 'unchanged']),
});

type WriterResult = z.infer<typeof WriterResult>;

/**
 * A worker-local capability. Neither the implementation nor the raw
 * writer input is an enumerable property of the command input.
 */
export class BoundWriter {
  readonly #writer: EntityWriter<unknown>;
  readonly #input: unknown;

  constructor(writer: EntityWriter<unknown>, input: unknown) {
    this.#writer = writer;
    this.#input = input;
    Object.freeze(this);
  }

  get entityType(): string {
    return this.#writer.entityType;
  }

  get natural(): boolean {
    return this.#writer.natural === true;
  }

  get preservesExternalRefs(): boolean {
    return this.natural && this.#writer.preservesExternalRefs === true;
  }

  async invoke(
    tx: CommandTx,
    ctx: HandlerContext,
    existingId: string | undefined,
    refs: Record<string, string>,
  ): Promise<WriterResult> {
    const parsed = this.#writer.input.safeParse(this.#input);
    if (!parsed.success) commitConflict();

    const result = await this.#writer.write(tx, ctx, {
      existingId,
      input: parsed.data,
      refs,
    });

    const checked = WriterResult.safeParse(result);
    if (!checked.success) commitConflict();

    return checked.data;
  }
}

export const CompiledImportWrite = z.strictObject({
  stage: z.string().min(1),
  writer: z.instanceof(BoundWriter),
  key: ExternalKey.nullable(),
  aliases: z.array(ExternalKey),
  refs: z.array(z.tuple([z.string(), ExternalKey])),
});

export type CompiledImportWrite = z.infer<typeof CompiledImportWrite>;

export type CompileImportWrite = (
  stage: string,
  write: PlannedWrite,
) => CompiledImportWrite;

/**
 * Construct once per commitPlan invocation from trusted registrations.
 * No global registry and no executable values accepted from JSON.
 */
export function compileImportWriters(
  writers: readonly EntityWriter<unknown>[],
): CompileImportWrite {
  const registered = new Map<string, EntityWriter<unknown>>();

  for (const writer of writers) {
    if (
      writer.op.length === 0 ||
      writer.entityType.length === 0 ||
      registered.has(writer.op)
    ) {
      throw new TypeError('Invalid import writer registration');
    }

    registered.set(writer.op, writer);
  }

  return (stage, write) => {
    const writer = registered.get(write.op);
    if (writer === undefined) commitConflict();

    return {
      stage,
      writer: new BoundWriter(writer, write.input),
      key: write.key,
      aliases: write.aliases ?? [],
      refs: Object.entries(write.refs ?? {}),
    };
  };
}
