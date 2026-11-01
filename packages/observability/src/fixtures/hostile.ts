// Hostile and unusual inputs for redact() and the logger. Test-only; excluded from the build.

/** `n` objects nested under `a`, ending in the string `'leaf'`. */
export function nest(n: number): unknown {
  let value: unknown = 'leaf';
  for (let i = 0; i < n; i++) value = { a: value };
  return value;
}

/** A fresh set each call, so no test can see another's mutations. */
export function hostileInputs() {
  const circular: Record<string, unknown> = { name: 'loop' };
  circular['self'] = circular;
  const circularError = new Error('loop');
  circularError.cause = circularError;

  const throwingGetter = Object.defineProperty({ ok: 1 }, 'bad', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });
  const throwingToJSON = {
    toJSON() {
      throw new Error('toJSON');
    },
  };
  const { proxy: revoked, revoke } = Proxy.revocable({}, {});
  revoke();
  const trap = () => {
    throw new Error('trap');
  };
  const throwingProxy = new Proxy(
    {},
    {
      get: trap,
      has: trap,
      ownKeys: trap,
      getPrototypeOf: trap,
      getOwnPropertyDescriptor: trap,
    },
  );
  const throwingError = Object.defineProperty(new Error('boom'), 'detail', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });

  return {
    circular,
    circularError,
    deep: nest(15),
    buffer: Buffer.from('abc'),
    typed: new Uint16Array(4),
    arrayBuffer: new ArrayBuffer(8),
    bigint: 10n,
    fn: () => 1,
    symbol: Symbol('s'),
    throwingGetter,
    throwingToJSON,
    revoked,
    throwingProxy,
    throwingError,
    frozen: Object.freeze({
      privateNote: 'frozen note',
      nested: Object.freeze({ a: 1 }),
    }),
  };
}
