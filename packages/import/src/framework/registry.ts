import type { EntityWriter } from '@tactus/commands';
import { z } from 'zod';
import type { Connector, RecordSchemas } from './connector.ts';
import type { MapStage } from './stage.ts';

const registrationName = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const connectorName = /^[a-z][a-z0-9_]*$/;
const recordName = /^([a-z][a-z0-9_]*)\.[a-z][a-z0-9_-]*$/;

function invalidRegistration(): never {
  throw new TypeError('Invalid import registration');
}

function checkName(name: string): void {
  if (
    typeof name !== 'string' ||
    !registrationName.test(name) ||
    Object.hasOwn(Object.prototype, name)
  ) {
    invalidRegistration();
  }
}

function registerName(names: Set<string>, name: string): void {
  checkName(name);

  if (names.has(name)) invalidRegistration();

  names.add(name);
}

function checkRecords(kind: string, records: RecordSchemas): void {
  if (typeof kind !== 'string' || !connectorName.test(kind)) {
    invalidRegistration();
  }

  const prototype: unknown = Object.getPrototypeOf(records);

  if (prototype !== Object.prototype && prototype !== null) {
    invalidRegistration();
  }

  const keys = Reflect.ownKeys(records);

  if (keys.length === 0) invalidRegistration();

  for (const key of keys) {
    if (typeof key !== 'string') invalidRegistration();

    const match = recordName.exec(key);

    if (match?.[1] !== kind) invalidRegistration();

    const descriptor = Object.getOwnPropertyDescriptor(records, key);

    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !Object.hasOwn(descriptor, 'value')
    ) {
      invalidRegistration();
    }

    const schema: unknown = descriptor.value;

    if (!(schema instanceof z.ZodType)) invalidRegistration();
  }
}

export function defineConnector<C, A, R extends RecordSchemas>(
  connector: Connector<C, A, R>,
): Connector<C, A, R> {
  try {
    checkRecords(connector.kind, connector.records);

    if (
      !(connector.configSchema instanceof z.ZodType) ||
      !(connector.credentialsSchema instanceof z.ZodType) ||
      typeof connector.check !== 'function' ||
      typeof connector.fetch !== 'function'
    ) {
      invalidRegistration();
    }

    return connector;
  } catch {
    throw new TypeError('Invalid import connector registration');
  }
}

export function validateConnectors(
  connectors: readonly Connector<unknown, unknown, RecordSchemas>[],
): void {
  const names = new Set<string>();

  for (const connector of connectors) {
    defineConnector(connector);
    registerName(names, connector.kind);
  }
}

function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}

export function defineStage<S extends MapStage>(stage: S): S {
  try {
    checkName(stage.name);

    if (
      !isArrayValue(stage.after) ||
      !isArrayValue(stage.kinds) ||
      typeof stage.run !== 'function'
    ) {
      invalidRegistration();
    }

    const dependencies = new Set<string>();

    for (const dependency of stage.after) {
      registerName(dependencies, dependency);

      if (dependency === stage.name) invalidRegistration();
    }

    const kinds = new Set<string>();

    for (const kind of stage.kinds) {
      registerName(kinds, kind.kind);

      if (
        !(kind.proposal instanceof z.ZodType) ||
        !(kind.value instanceof z.ZodType)
      ) {
        invalidRegistration();
      }
    }

    return stage;
  } catch {
    throw new TypeError('Invalid import stage registration');
  }
}

export function defineWriter<I>(writer: EntityWriter<I>): EntityWriter<I> {
  try {
    checkName(writer.op);
    checkName(writer.entityType);

    if (
      !(writer.input instanceof z.ZodType) ||
      typeof writer.write !== 'function' ||
      (writer.natural !== undefined && typeof writer.natural !== 'boolean') ||
      (writer.preservesExternalRefs !== undefined &&
        typeof writer.preservesExternalRefs !== 'boolean') ||
      (writer.preservesExternalRefs === true && writer.natural !== true)
    ) {
      invalidRegistration();
    }

    return writer;
  } catch {
    throw new TypeError('Invalid import writer registration');
  }
}

export function validateWriters(
  writers: readonly EntityWriter<unknown>[],
): void {
  const operations = new Set<string>();

  for (const writer of writers) {
    defineWriter(writer);
    registerName(operations, writer.op);
  }
}

/**
 * Stable topological ordering. Independently ready stages retain their
 * registration order. All state belongs to this invocation.
 */
export function orderStages(stages: readonly MapStage[]): readonly MapStage[] {
  const names = new Set<string>();
  const kinds = new Set<string>();
  const remaining = new Map<string, number>();
  const dependents = new Map<string, MapStage[]>();
  const ready: MapStage[] = [];

  for (const stage of stages) {
    defineStage(stage);
    registerName(names, stage.name);

    for (const kind of stage.kinds) {
      registerName(kinds, kind.kind);
    }

    remaining.set(stage.name, stage.after.length);

    if (stage.after.length === 0) ready.push(stage);
  }

  for (const stage of stages) {
    for (const dependency of stage.after) {
      if (!names.has(dependency)) {
        throw new TypeError('Unknown import stage dependency');
      }

      const children = dependents.get(dependency) ?? [];
      children.push(stage);
      dependents.set(dependency, children);
    }
  }

  const ordered: MapStage[] = [];

  for (let index = 0; index < ready.length; index += 1) {
    const stage = ready[index];

    if (stage === undefined) invalidRegistration();

    ordered.push(stage);

    for (const child of dependents.get(stage.name) ?? []) {
      const count = remaining.get(child.name);

      if (count === undefined || count < 1) invalidRegistration();

      remaining.set(child.name, count - 1);

      if (count === 1) ready.push(child);
    }
  }

  if (ordered.length !== stages.length) {
    throw new TypeError('Import stage dependency cycle');
  }

  return ordered;
}
