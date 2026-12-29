import { Temporal } from '@tactus/clock';
import type { MessageDescriptor } from 'react-intl';

const prefix = 'tactus.asOf.';

// The API echoes encodeInstant() (Postgres UTC), but accepts RFC 3339 on input.
// Keep the browser independent of the database driver.
function storedValue(instant: Temporal.Instant) {
  return instant
    .toString({ fractionalSecondDigits: 6 })
    .replace('T', ' ')
    .replace('Z', '+00');
}

export function parseInstant(text: string | null) {
  if (text === null) return null;
  try {
    return Temporal.Instant.from(text);
  } catch {
    return null;
  }
}

export interface Snapshot {
  readonly version: number;
  readonly asOf: Temporal.Instant | null;
  readonly applied: Temporal.Instant | null;
  readonly mismatch: boolean;
  // The status notice announces a refusal even if it is later dismissed.
  readonly refused: boolean;
  readonly notice: MessageDescriptor | null;
}

export interface TimeTravelState {
  get(orgId: string): Temporal.Instant | null;
  set(orgId: string, instant: Temporal.Instant): void;
  clear(orgId: string, notice?: MessageDescriptor): void;
  applied(orgId: string): Temporal.Instant | null;
  subscribe: (listener: () => void) => () => void;
  snapshot(orgId: string): Snapshot;
  echo(
    orgId: string,
    applied: Temporal.Instant | null,
    mismatch: boolean,
  ): void;
  dismiss(orgId: string): void;
  reset(): void;
}

export function createTimeTravelState(
  storage: Storage | null,
  invalidate?: (orgId: string) => void,
): TimeTravelState {
  const listeners = new Set<() => void>();
  const orgs = new Map<string, Snapshot>();
  let version = 0;
  // Storage can become unavailable after the tab starts. Never let a failed
  // read or cleanup block the current view or the session teardown.
  function access<T>(operation: (store: Storage) => T) {
    try {
      return storage && operation(storage);
    } catch {
      return null;
    }
  }

  function persist(id: string, instant: Temporal.Instant | null) {
    const key = prefix + id;
    // Do not leave the previous instant behind on a quota failure.
    access((store) => {
      store.removeItem(key);
    });
    if (instant)
      access((store) => {
        store.setItem(key, storedValue(instant));
      });
  }

  function initial(
    asOf: Temporal.Instant | null,
    notice: MessageDescriptor | null,
  ): Snapshot {
    return {
      version: ++version,
      asOf,
      applied: null,
      mismatch: false,
      refused: notice !== null,
      notice,
    };
  }

  function snapshot(id: string) {
    let entry = orgs.get(id);
    if (!entry) {
      const text = access((store) => store.getItem(prefix + id));
      const instant = parseInstant(text);
      const valid = instant && storedValue(instant) === text ? instant : null;
      if (text !== null && !valid) persist(id, null);
      entry = initial(valid, null);
      orgs.set(id, entry);
    }
    return entry;
  }

  function publish(id: string, next: Snapshot) {
    orgs.set(id, next);
    listeners.forEach((listener) => {
      listener();
    });
  }

  function change(
    id: string,
    instant: Temporal.Instant | null,
    notice: MessageDescriptor | null,
  ) {
    invalidate?.(id);
    persist(id, instant);
    publish(id, initial(instant, notice));
  }

  return {
    snapshot,
    get: (id) => snapshot(id).asOf,
    applied: (id) => snapshot(id).applied,
    set(id, instant) {
      change(
        id,
        instant.round({ smallestUnit: 'microsecond', roundingMode: 'floor' }),
        null,
      );
    },
    clear(id, notice) {
      change(id, null, notice ?? null);
    },
    echo(id, applied, mismatch) {
      const current = snapshot(id);
      if (
        current.mismatch === mismatch &&
        (current.applied === applied ||
          (applied && current.applied?.equals(applied)))
      )
        return;
      publish(id, { ...current, applied, mismatch });
    },
    dismiss(id) {
      publish(id, { ...snapshot(id), notice: null });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // Called together with session teardown, including orgs not yet opened after reload.
    reset() {
      orgs.clear();
      access((store) => {
        for (let i = store.length - 1; i >= 0; i--) {
          const key = store.key(i);
          if (key?.startsWith(prefix)) store.removeItem(key);
        }
      });
    },
  };
}
