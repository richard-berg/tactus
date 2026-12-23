// An in-process SMTP server on 127.0.0.1 that records what it receives.
import type { AddressInfo, Socket } from 'node:net';
import { setTimeout } from 'node:timers/promises';
import { SMTPServer, type SMTPServerOptions } from 'smtp-server';
import { selfSignedCertificate } from './cert.ts';

export const certificate = selfSignedCertificate();

export interface Received {
  /** Whether the session was encrypted when MAIL FROM arrived. */
  secure: boolean;
  from: string;
  to: string[];
  data?: Buffer;
}

export interface TestServerOptions {
  secure?: boolean;
  offerStartTls?: boolean;
  /** Refuse the message after DATA with this reply. */
  reply?: { code: number; text: (session: Received) => string };
  /** Refuse these recipients at RCPT TO. */
  refuse?: (address: string) => number | undefined;
  /** Drop the connection once DATA has arrived. */
  drop?: boolean;
  /** Drop the connection at the MAIL FROM of the second message. */
  dropSecond?: boolean;
  auth?: { user: string; password: string };
}

export interface TestServer {
  port: number;
  received: Received[];
  connections: () => number;
  close(): Promise<void>;
}

const failure = (code: number, message: string) =>
  Object.assign(new Error(message), { responseCode: code });

export async function startSmtpServer(
  options: TestServerOptions = {},
): Promise<TestServer> {
  const received: Received[] = [];
  let connections = 0;
  const sockets = new Set<Socket>();
  const serverOptions: SMTPServerOptions = {
    logger: false,
    key: certificate.key,
    cert: certificate.cert,
    secure: options.secure === true,
    disabledCommands: [
      ...(options.offerStartTls === false ? ['STARTTLS'] : []),
      ...(options.auth ? [] : ['AUTH']),
    ],
    allowInsecureAuth: true,
    disableReverseLookup: true,
    onConnect(_session, callback) {
      connections += 1;
      callback();
    },
    onAuth(auth, _session, callback) {
      if (
        auth.username === options.auth?.user &&
        auth.password === options.auth?.password
      ) {
        callback(null, { user: auth.username });
      } else {
        callback(failure(535, 'bad credentials'));
      }
    },
    onMailFrom(address, session, callback) {
      received.push({ secure: session.secure, from: address.address, to: [] });
      if (options.dropSecond && received.length === 2) {
        for (const socket of sockets) socket.destroy();
        return;
      }
      callback();
    },
    onRcptTo(address, _session, callback) {
      const code = options.refuse?.(address.address);
      if (code !== undefined) {
        callback(failure(code, `no such user ${address.address}`));
        return;
      }
      received.at(-1)?.to.push(address.address);
      callback();
    },
    onData(stream, _session, callback) {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        const message = received.at(-1);
        if (message) message.data = Buffer.concat(chunks);
        if (options.drop) {
          for (const socket of sockets) socket.destroy();
          return;
        }
        if (options.reply && message) {
          callback(failure(options.reply.code, options.reply.text(message)));
          return;
        }
        callback();
      });
    },
  };
  const server = new SMTPServer(serverOptions);
  // A client that refuses the certificate surfaces here.
  server.on('error', () => {});
  // Forgotten once closed: destroying the socket under a failed TLS handshake crashes Node.
  server.server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.server.address() as AddressInfo;
  return {
    port,
    received,
    connections: () => connections,
    close: async () => {
      // Closing while a failed handshake is still being torn down in the same process can crash
      // Node, so let it finish first.
      await setTimeout(100);
      await new Promise<void>((resolve) => {
        for (const socket of sockets) if (!socket.destroyed) socket.destroy();
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
