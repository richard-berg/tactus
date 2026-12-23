// A throwaway self-signed certificate for 127.0.0.1, made when a test starts and never committed.
// node:crypto signs but can't build X.509, so this writes the few DER fields a TLS client checks.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

function der(tag: number, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  const size: number[] = [];
  for (let n = body.length; n > 0; n >>= 8) size.unshift(n & 0xff);
  const length =
    body.length < 128 ? [body.length] : [0x80 | size.length, ...size];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const sequence = (...parts: Uint8Array[]) => der(0x30, ...parts);
const oid = (...bytes: number[]) => der(0x06, Buffer.from(bytes));
const bits = (content: Uint8Array) => der(0x03, Buffer.from([0]), content);
const time = (text: string) => der(0x17, Buffer.from(text, 'ascii'));

export function selfSignedCertificate(): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const ecdsaSha256 = sequence(
    oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02),
  );
  const name = sequence(
    der(
      0x31,
      sequence(oid(0x55, 0x04, 0x03), der(0x0c, Buffer.from('mail test'))),
    ),
  );
  const extension = (id: Buffer, value: Buffer) =>
    sequence(id, der(0x04, value));
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    ecdsaSha256,
    name,
    sequence(time('200101000000Z'), time('491231235959Z')),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(
      0xa3,
      sequence(
        // basicConstraints CA:TRUE, so it can be its own trust anchor.
        extension(
          oid(0x55, 0x1d, 0x13),
          sequence(der(0x01, Buffer.from([0xff]))),
        ),
        // subjectAltName IP:127.0.0.1
        extension(
          oid(0x55, 0x1d, 0x11),
          sequence(der(0x87, Buffer.from([127, 0, 0, 1]))),
        ),
      ),
    ),
  );
  const certificate = sequence(
    tbs,
    ecdsaSha256,
    bits(sign('sha256', tbs, privateKey)),
  );
  const lines = certificate.toString('base64').match(/.{1,64}/g) ?? [];
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`,
  };
}
