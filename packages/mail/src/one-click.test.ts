import { setImmediate } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { mail } from './fixtures/mail.ts';
import { isOneClickPost, oneClickHeaders } from './one-click.ts';
import { createRecordingMailProvider, decodeMime } from './testing.ts';

const endpoint = new URL('https://app.example.test/unsubscribe/opaque-test');

test('both headers survive recorded MIME and the advertised form works in either encoding', async () => {
  const provider = createRecordingMailProvider();
  const headers = oneClickHeaders(endpoint);
  expect(headers).not.toBeNull();
  await provider.send(mail({ headers: headers ?? {} }));
  expect(provider.sent).toHaveLength(1);
  const decoded = await decodeMime(provider.sent[0]?.raw ?? '');
  expect(decoded.headers['list-unsubscribe']).toBe(`<${endpoint.href}>`);
  expect(decoded.headers['list-unsubscribe-post']).toBe(
    'List-Unsubscribe=One-Click',
  );
  const [field = '', value = ''] =
    decoded.headers['list-unsubscribe-post']?.split('=') ?? [];
  const multipart = new FormData();
  multipart.set(field, value);
  for (const body of [multipart, new URLSearchParams({ [field]: value })])
    expect(
      await isOneClickPost(new Request(endpoint, { method: 'POST', body })),
    ).toBe(true);
});

test('rejects URLs that cannot be a single safe HTTPS header target', () => {
  for (const url of [
    'http://app.example.test/unsubscribe/opaque-test',
    'https://test:private@app.example.test/unsubscribe/opaque-test',
    'https://app.example.test/unsubscribe/opaque-test#private',
    'https://app.example.test/unsubscribe/' + 'x'.repeat(1000),
    'mailto:test@example.test',
  ])
    expect(oneClickHeaders(new URL(url))).toBeNull();
});

test('a scanner GET, unrelated body, repeated fields or an uploaded file cannot opt out', async () => {
  expect(await isOneClickPost(new Request(endpoint))).toBe(false);
  const upload = new FormData();
  upload.set('List-Unsubscribe', new Blob(['One-Click']), 'private.txt');
  for (const body of [
    'List-Unsubscribe=One-Click',
    new URLSearchParams('List-Unsubscribe=one-click'),
    new URLSearchParams(
      'List-Unsubscribe=One-Click&List-Unsubscribe=One-Click',
    ),
    new URLSearchParams('List-Unsubscribe=One-Click&org=foreign'),
    upload,
  ])
    expect(
      await isOneClickPost(new Request(endpoint, { method: 'POST', body })),
    ).toBe(false);
  const malformed = new Request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'multipart/form-data; boundary=test' },
    body: 'invalid form',
  });
  expect(await isOneClickPost(malformed)).toBe(false);
});

test('cancels an oversized stream even when it claims a small content length', async () => {
  const cancel = vi.fn<() => void>();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(4097));
    },
    cancel,
  });
  const request = new Request(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': '26',
    },
    body,
    ...{ duplex: 'half' },
  });
  expect(await isOneClickPost(request)).toBe(false);
  expect(cancel).toHaveBeenCalledOnce();
});

test('rejects an oversized body while the other stream branch remains open', async () => {
  const [incoming, sibling] = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(4097));
    },
  }).tee();
  try {
    const request = new Request(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: incoming,
      ...{ duplex: 'half' },
    });
    expect(
      await Promise.race([
        isOneClickPost(request),
        setImmediate('still pending'),
      ]),
    ).toBe(false);
  } finally {
    await sibling.cancel();
  }
});
