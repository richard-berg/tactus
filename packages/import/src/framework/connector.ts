import type { Clock } from '@tactus/clock';
import type { ConnectorKind } from '@tactus/domain';
import type { Logger } from '@tactus/observability';
import type { z } from 'zod';
import type { SnapshotWriter } from './snapshot.ts';

export interface GuardedHttp {
  fetch(
    input: string | URL,
    init?: {
      method?: string;
      headers?: HeadersInit;
      body?: string | Uint8Array | URLSearchParams | null;
      redirect?: 'follow' | 'manual' | 'error';
      signal?: AbortSignal;
    },
  ): Promise<Response>;
}

export interface ConnectorContext<TConfig, TCredentials> {
  config: TConfig;
  credentials: TCredentials;
  http: GuardedHttp;
  clock: Clock;
  log: Logger;
  signal: AbortSignal;

  sleep(ms: number): Promise<void>;

  progress(update: { phase: string; done: number; total?: number }): void;
}

export type RecordSchemas = Record<string, z.ZodType>;

export interface Connector<
  TConfig,
  TCredentials,
  TRecords extends RecordSchemas,
> {
  kind: ConnectorKind;
  maxResponseBytes?: number;

  configSchema: z.ZodType<TConfig>;
  credentialsSchema: z.ZodType<TCredentials>;
  records: TRecords;

  check(ctx: ConnectorContext<TConfig, TCredentials>): Promise<void>;

  fetch(
    ctx: ConnectorContext<TConfig, TCredentials>,
    out: SnapshotWriter<TRecords>,
  ): Promise<void>;
}
