import { z } from '@hono/zod-openapi';
import {
  decodeAttestationObject,
  isoBase64URL,
  isoCBOR,
} from '@simplewebauthn/server/helpers';
import type { Passkey } from '@better-auth/passkey';

const binary = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9_-]+$/);
const type = z.literal('public-key');
const transports = z.array(
  z.enum(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']),
);
const credential = z.object({
  type,
  id: binary,
  rawId: binary,
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  // No extension outputs are used by the relying party.
  clientExtensionResults: z.object({
    appid: z.boolean().optional(),
    credProps: z.object({ rk: z.boolean().optional() }).optional(),
    hmacCreateSecret: z.boolean().optional(),
  }),
});
export const registrationBody = z.object({
  response: credential.extend({
    response: z.object({
      clientDataJSON: binary,
      attestationObject: binary,
      authenticatorData: binary.optional(),
      transports: transports.optional(),
      publicKeyAlgorithm: z.int().optional(),
      publicKey: binary.optional(),
    }),
  }),
  name: z
    .string()
    .trim()
    .max(60)
    .refine((value) => !value.includes('\0'))
    .optional(),
});
export const assertionBody = z.object({
  response: credential.extend({
    response: z.object({
      clientDataJSON: binary,
      authenticatorData: binary,
      signature: binary,
      userHandle: binary.optional(),
    }),
  }),
});

// Accept only the requested 'none' format. Certificate-backed formats
// can initiate network lookups during verification, before plugin hooks run.
export function isNoneAttestation(encoded: string): boolean {
  try {
    const object = decodeAttestationObject(isoBase64URL.toBuffer(encoded));
    if (
      !(object instanceof Map) ||
      object.size !== 3 ||
      object.get('fmt') !== 'none'
    )
      return false;
    const statement: unknown = object.get('attStmt');
    return (
      statement instanceof Map &&
      statement.size === 0 &&
      object.get('authData') instanceof Uint8Array &&
      // The library decodes only the first CBOR item. Reject trailing data.
      isoBase64URL.fromBuffer(isoCBOR.encode(object)) === encoded
    );
  } catch {
    return false;
  }
}

const userVerification = z.literal('preferred');
export const creationOptions = z
  .object({
    rp: z.object({ id: z.string(), name: z.literal('Tactus') }),
    user: z.object({ id: binary, name: z.string(), displayName: z.string() }),
    challenge: binary,
    pubKeyCredParams: z.array(z.object({ type, alg: z.int() })),
    timeout: z.number(),
    excludeCredentials: z.array(
      z.object({ type, id: binary, transports: transports.optional() }),
    ),
    authenticatorSelection: z.object({
      residentKey: z.literal('required'),
      requireResidentKey: z.literal(true),
      userVerification,
    }),
    attestation: z.literal('none'),
  })
  .openapi('PasskeyCreationOptions');

export const requestOptions = z
  .object({
    challenge: binary,
    rpId: z.string(),
    timeout: z.number(),
    userVerification,
  })
  .openapi('PasskeyRequestOptions');

export const summary = z
  .object({
    id: z.uuid(),
    name: z.string().nullable(),
    createdAt: z.iso.datetime(),
    deviceType: z.string(),
    backedUp: z.boolean(),
  })
  .openapi('PasskeySummary');

export function passkeySummary(key: Passkey) {
  return summary.parse({
    ...key,
    name: key.name ?? null,
    createdAt: key.createdAt.toISOString(),
  });
}
