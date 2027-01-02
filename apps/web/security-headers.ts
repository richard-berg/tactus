export const SPA_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ');
export const SPA_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': SPA_CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=()',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
};

/** Exact Workers static asset header file, also checked by the release verifier. */
export function staticHeaders() {
  const lines = Object.entries(SPA_HEADERS).map(
    ([name, value]) => '  ' + name + ': ' + value,
  );
  return ['/*', ...lines, ''].join('\n');
}
