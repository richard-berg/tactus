import { getEventListeners } from 'node:events';
import { expect, test, vi } from 'vitest';
import { limitBody } from './response.ts';

const source = () =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  });

test.each(['read to the end', 'cancelled'])(
  'a body %s leaves no listener on the signal',
  async (how) => {
    const { signal } = new AbortController();
    const done = vi.fn();
    const body = limitBody(
      source(),
      10,
      signal,
      { tooLarge: vi.fn(), broken: vi.fn() },
      done,
    );
    if (how === 'cancelled') await body.cancel();
    else await new Response(body).arrayBuffer();
    expect(done).toHaveBeenCalled();
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
  },
);
