// Local servers for the HTTP tests. Loopback and ephemeral ports only.
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach } from 'vitest';

export interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
  remoteAddress: string | undefined;
  localAddress: string | undefined;
}

export interface TestServer {
  port: number;
  /** `http://127.0.0.1:<port>` */
  url: string;
  connections: number;
  requests: Seen[];
}

type Handler = (req: IncomingMessage, res: ServerResponse, seen: Seen) => void;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close()));
});

export async function startServer(
  handler: Handler = (_req, res) => res.end('ok'),
): Promise<TestServer> {
  const state: TestServer = { port: 0, url: '', connections: 0, requests: [] };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const seen: Seen = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks),
        remoteAddress: req.socket.remoteAddress,
        localAddress: req.socket.localAddress,
      };
      state.requests.push(seen);
      handler(req, res, seen);
    });
  });
  server.on('connection', () => {
    state.connections += 1;
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  state.port = (server.address() as AddressInfo).port;
  state.url = `http://127.0.0.1:${String(state.port)}`;
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  return state;
}

/** A port with nothing listening on it. */
export async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

export { loopback, OPTIONS, testClient } from './client.ts';
