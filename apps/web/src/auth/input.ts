/** Check both the literal path and its decoded form before handing it to the router. */
export function safeNext(next: string | undefined): string {
  if (!next?.startsWith('/')) return '/';
  try {
    for (const path of [next, decodeURIComponent(next)]) {
      if (
        /^\/[/\\]/u.test(path) ||
        /\p{Cc}/u.test(path) ||
        new URL(path, 'https://app.example.test').pathname.startsWith('//')
      )
        return '/';
    }
    return next;
  } catch {
    return '/';
  }
}

export function normalizeCode(input: string): string {
  return input.replace(/\D/gu, '').slice(0, 6);
}
