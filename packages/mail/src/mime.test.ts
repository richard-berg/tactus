import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fakeFetch, mail, testDeps, sesConfig } from './fixtures/mail.ts';
import { buildMime, createSesMailProvider } from './index.ts';
import { decodeMime } from './testing.ts';

const build = (overrides = {}) =>
  buildMime(mail(overrides), { messageIdDomain: 'mail.example.test' });

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

describe('buildMime', () => {
  test('the headers, text, and HTML parse back exactly, with non-ASCII names and subjects', async () => {
    const { raw } = await build({
      from: {
        address: 'notify@mail.example.test',
        name: 'Chœur Étoile via Tactus',
      },
      to: [
        { address: 'member@example.test', name: 'Zoë Ångström' },
        { address: 'second@example.test' },
      ],
      cc: [{ address: 'cc@example.test', name: 'Carbon Copy' }],
      replyTo: [{ address: 'reply@example.test', name: 'Répondre' }],
      subject:
        'Répétition déplacée — 合唱団の練習は七時からです、よろしくお願いします',
      text:
        'Première ligne.\nSecond line, with = signs and a very long tail: ' +
        'é'.repeat(200),
      html: '<p>Première <b>ligne</b> = 1</p>',
      headers: {
        'List-Unsubscribe':
          '<https://example.test/u/' +
          'a'.repeat(100) +
          '>, <mailto:u@example.test>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        'Auto-Submitted': 'auto-generated',
        'In-Reply-To': '<one@example.test>',
        References: '<zero@example.test> <one@example.test>',
      },
    });
    const decoded = await decodeMime(raw);
    expect(decoded.headers).toMatchObject({
      from: 'Chœur Étoile via Tactus <notify@mail.example.test>',
      to: 'Zoë Ångström <member@example.test>, second@example.test',
      cc: 'Carbon Copy <cc@example.test>',
      'reply-to': 'Répondre <reply@example.test>',
      subject:
        'Répétition déplacée — 合唱団の練習は七時からです、よろしくお願いします',
      'list-unsubscribe':
        '<https://example.test/u/' +
        'a'.repeat(100) +
        '>, <mailto:u@example.test>',
      'list-unsubscribe-post': 'List-Unsubscribe=One-Click',
      'auto-submitted': 'auto-generated',
      'in-reply-to': '<one@example.test>',
      references: '<zero@example.test> <one@example.test>',
    });
    expect(decoded.text).toBe(
      'Première ligne.\nSecond line, with = signs and a very long tail: ' +
        'é'.repeat(200),
    );
    expect(decoded.html).toBe('<p>Première <b>ligne</b> = 1</p>');
    expect(decoded.headers['x-mailer']).toBeUndefined();
    // Every line ends with CRLF, so SMTP delivers these bytes unchanged.
    expect(Buffer.from(raw).toString('latin1')).toMatch(/\r\n$/);
    expect(Buffer.from(raw).toString('latin1')).not.toMatch(/(?<!\r)\n/);
  });

  test('a text-only message has no HTML', async () => {
    const decoded = await decodeMime((await build()).raw);
    expect(decoded.text.trimEnd()).toBe('The rehearsal is at seven.');
    expect(decoded.html).toBeNull();
  });

  test('Bcc is not in the message', async () => {
    const { raw } = await build({
      bcc: [{ address: 'hidden@example.test', name: 'Hidden' }],
    });
    const text = Buffer.from(raw).toString('latin1');
    expect(text).not.toContain('hidden@example.test');
    expect(text.toLowerCase()).not.toContain('bcc:');
  });

  test('Message-ID is <uuid@from-domain>, and two builds give different IDs', async () => {
    const first = await build();
    const second = await build();
    const shape =
      /^<[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}@mail\.example\.test>$/;
    expect(first.messageId).toMatch(shape);
    expect(second.messageId).toMatch(shape);
    expect(second.messageId).not.toBe(first.messageId);
    expect((await decodeMime(first.raw)).headers['message-id']).toBe(
      first.messageId,
    );
  });

  test('HTML with remote, file, and cid references reads no file and makes no request', async () => {
    const spies = [
      vi.spyOn(fs, 'createReadStream'),
      vi.spyOn(fs, 'readFile'),
      vi.spyOn(fs, 'readFileSync'),
      vi.spyOn(fs, 'open'),
      vi.spyOn(fs, 'stat'),
      vi.spyOn(http, 'request'),
      vi.spyOn(https, 'request'),
    ];
    syncBuiltinESMExports();
    const html =
      '<img src="https://169.254.169.254/"><img src="file:///etc/passwd"><img src="cid:logo@example.test">';
    const { raw } = await build({ html });
    const { fetch, requests } = fakeFetch();
    await createSesMailProvider(sesConfig, testDeps(fetch).deps).send(
      mail({ html }),
    );
    expect(requests).toHaveLength(1); // the SendEmail call and nothing else
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect((await decodeMime(raw)).html).toBe(html);
  });
});
