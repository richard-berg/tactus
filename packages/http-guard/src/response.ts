// Builds the Response a caller gets, with the size cap on its decoded body.

export interface ResponseParts {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: ReadableStream<Uint8Array> | null;
  url: string;
  redirected: boolean;
}

/**
 * Passes `source` through, up to `max` bytes. `signal` aborting errors the stream at once, whether or
 * not the caller is reading. `fail` must abort `signal`.
 */
export function limitBody(
  source: ReadableStream<Uint8Array>,
  max: number,
  signal: AbortSignal,
  fail: { tooLarge(): void; broken(error: unknown): void },
  done: () => void,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let total = 0;
  let onAbort = () => {};
  // A listener left on the signal would keep it, and the caller's, alive.
  const settle = () => {
    signal.removeEventListener('abort', onAbort);
    done();
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        onAbort = () => {
          settle();
          controller.error(signal.reason);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      },
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (signal.aborted) return;
          if (chunk.done) {
            settle();
            controller.close();
          } else if (total + chunk.value.byteLength > max) {
            fail.tooLarge();
          } else {
            total += chunk.value.byteLength;
            controller.enqueue(chunk.value);
          }
        } catch (error) {
          if (!signal.aborted) fail.broken(error);
        }
      },
      async cancel() {
        settle();
        // An upstream error here could quote the URL or the body.
        await reader.cancel().catch(() => {});
      },
    },
    { highWaterMark: 0 },
  );
}

/** A standard Response whose `url` and `redirected` describe the request, as fetch()'s do. */
export function toResponse(parts: ResponseParts): Response {
  const decorate = (response: Response): Response =>
    Object.defineProperties(response, {
      url: { value: parts.url },
      redirected: { value: parts.redirected },
      clone: {
        value: () => decorate(Response.prototype.clone.call(response)),
      },
    });
  return decorate(
    new Response(parts.body, {
      status: parts.status,
      statusText: parts.statusText,
      headers: parts.headers,
    }),
  );
}
