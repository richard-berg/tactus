// RFC 8058 wire format. Minting and verifying the opaque recipient link and
// writing the opt-out belong to the caller.
const field = 'List-Unsubscribe';
const value = 'One-Click';
const maxBodyBytes = 4096;

/** Emit the pair only for a complete HTTPS URL supplied by the link issuer. */
export function oneClickHeaders(url: URL) {
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    /[<>#\s]/.test(url.href) ||
    // Keep the unfolded header within RFC 5322's line limit.
    url.href.length > 970
  )
    return null;
  return {
    [field]: `<${url.href}>`,
    'List-Unsubscribe-Post': `${field}=${value}`,
  };
}

/**
 * Check the POST supplied by a mailbox client. Link authentication and any
 * future transaction are independent of this body validation.
 */
export async function isOneClickPost(request: Request): Promise<boolean> {
  const contentType = request.headers.get('content-type');
  const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase();
  if (
    request.method !== 'POST' ||
    !request.body ||
    !contentType ||
    (mediaType !== 'multipart/form-data' &&
      mediaType !== 'application/x-www-form-urlencoded')
  )
    return false;

  try {
    // Bound bytes read from the stream even when Content-Length is missing
    // or disagrees with the received body.
    const body = new Uint8Array(maxBodyBytes);
    const reader = request.body.getReader();
    let size = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        if (size + next.value.byteLength > maxBodyBytes) {
          // A tee may keep cancellation pending while its other branch is open.
          void reader.cancel().catch(() => undefined);
          return false;
        }
        body.set(next.value, size);
        size += next.value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    const form = await new Response(body.subarray(0, size), {
      headers: { 'content-type': contentType },
    }).formData();
    const entries = [...form];
    return (
      entries.length === 1 &&
      entries[0]?.[0] === field &&
      entries[0][1] === value
    );
  } catch {
    return false;
  }
}
