import { expect, test } from 'vitest';
import { NotificationInbox } from './notifications.ts';

test.each(['a', '𝄞'])(
  'inbox limits count each %s as one character, matching PostgreSQL char_length',
  (character) => {
    const title = character.repeat(200);
    const summary = character.repeat(500);
    expect(NotificationInbox.parse({ title, summary })).toEqual({
      title,
      summary,
    });
    expect(
      NotificationInbox.safeParse({ title: title + character, summary })
        .success,
    ).toBe(false);
    expect(
      NotificationInbox.safeParse({ title, summary: summary + character })
        .success,
    ).toBe(false);
  },
);
