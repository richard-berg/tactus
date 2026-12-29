import { z } from 'zod';

export const AppOrigin = z.string().transform((value, ctx) => {
  const match =
    /^(https?):\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/i.exec(
      value,
    );

  const invalid = () => {
    ctx.addIssue({ code: 'custom' });
    return z.NEVER;
  };

  const host = match?.[2]?.toLowerCase();
  if (!host || !URL.canParse(value)) return invalid();

  const url = new URL(value);
  if (
    url.hostname !== host ||
    url.port === '0' ||
    (!host.startsWith('[') && !z.hostname().safeParse(host).success)
  ) {
    return invalid();
  }

  if (
    url.protocol !== 'https:' &&
    host !== 'localhost' &&
    host !== '127.0.0.1'
  ) {
    return invalid();
  }

  return url.origin;
});
