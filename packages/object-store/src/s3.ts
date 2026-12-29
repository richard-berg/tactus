import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { createStore, type ObjectStore, ObjectStoreError } from './store.ts';

interface S3Options {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  maxObjectBytes?: number;
}

// The logger walks causes, including message, stack, nested errors and enumerable
// service fields. Keep the SDK exception and status, never its response or text.
function sdkError(error: unknown, reading = false): ObjectStoreError {
  if (error instanceof ObjectStoreError) return error;
  if (!(error instanceof Error)) return new ObjectStoreError('backend');

  const service = error instanceof S3ServiceException ? error : undefined;
  const status = service?.$metadata.httpStatusCode;
  const missing =
    reading &&
    (error.name === 'NoSuchKey' ||
      error.name === 'NotFound' ||
      (status === 404 && error.name !== 'NoSuchBucket'));
  const code = missing ? 'not_found' : 'backend';
  const metadata = status === undefined ? {} : { httpStatusCode: status };
  const fields = Object.getOwnPropertyNames(error);
  const fault = service?.$fault;
  // Some SDK releases attach a non-configurable $response. In that case
  // reconstruct just the service exception's safe diagnostic fields.
  if (
    !Object.isExtensible(error) ||
    fields.some(
      (field) => !Object.getOwnPropertyDescriptor(error, field)?.configurable,
    )
  ) {
    const cause = new S3ServiceException({
      name: 'S3ServiceException',
      message: 'Object storage backend error',
      $fault: fault ?? 'client',
      $metadata: metadata,
    });
    return new ObjectStoreError(code, { cause });
  }
  for (const field of fields) Reflect.deleteProperty(error, field);
  error.message = 'Object storage backend error';
  if (service) Object.assign(error, { $metadata: metadata, $fault: fault });
  return new ObjectStoreError(code, { cause: error });
}

async function* readBody(
  body: AsyncIterable<unknown>,
): AsyncIterable<Uint8Array> {
  try {
    for await (const chunk of body) {
      if (!(chunk instanceof Uint8Array)) throw new ObjectStoreError('backend');
      yield chunk;
    }
  } catch (error) {
    throw sdkError(error);
  }
}

export function createS3ObjectStore(options: S3Options): ObjectStore {
  return createAdapter(options).store;
}

/** Package-private so integration tests can observe SDK commands and their results. */
export function createAdapter(options: S3Options) {
  const { endpoint, region, bucket, accessKeyId, secretAccessKey } = options;
  const client = new S3Client({
    endpoint,
    region,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
    // Local Garage stays on loopback. Pin the SDK defaults so a shared
    // AWS profile cannot enable metadata lookups via defaults_mode=auto.
    ...(URL.parse(endpoint)?.hostname === '127.0.0.1' && {
      defaultsMode: 'legacy',
      followRegionRedirects: false,
    }),
    // Avoid optional AWS-specific request checksums on S3-compatible servers.
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });

  const store = createStore(
    {
      async write(key, chunks, opts) {
        const body = Readable.from(chunks);
        try {
          // A size violation fails the source stream. Upload then aborts the
          // multipart session before done() rejects, including uploaded parts.
          const upload = new Upload({
            client,
            params: {
              Bucket: bucket,
              Key: key,
              Body: body,
              ContentType: opts.contentType,
              ContentEncoding: opts.contentEncoding,
            },
            leavePartsOnError: false,
          });
          await upload.done();
        } catch (error) {
          throw sdkError(error);
        } finally {
          body.destroy();
        }
      },

      async read(key) {
        try {
          const { Body } = await client.send(
            new GetObjectCommand({ Bucket: bucket, Key: key }),
          );
          if (!(Body instanceof Readable)) {
            throw new ObjectStoreError('backend');
          }
          return readBody(Body);
        } catch (error) {
          throw sdkError(error, true);
        }
      },

      async head(key) {
        try {
          const { ContentLength } = await client.send(
            new HeadObjectCommand({ Bucket: bucket, Key: key }),
          );
          if (ContentLength === undefined) {
            throw new ObjectStoreError('backend');
          }
          return { size: ContentLength };
        } catch (error) {
          const mapped = sdkError(error, true);
          if (mapped.code === 'not_found') return null;
          throw mapped;
        }
      },

      async *list(prefix) {
        let token: string | undefined;
        try {
          for (;;) {
            const page = await client.send(
              new ListObjectsV2Command({
                Bucket: bucket,
                Prefix: prefix,
                ContinuationToken: token,
              }),
            );
            for (const { Key, Size } of page.Contents ?? []) {
              if (Key === undefined || Size === undefined) {
                throw new ObjectStoreError('backend');
              }
              yield { key: Key, size: Size };
            }
            if (!page.IsTruncated) return;
            if (
              !page.NextContinuationToken ||
              page.NextContinuationToken === token
            ) {
              throw new ObjectStoreError('backend');
            }
            token = page.NextContinuationToken;
          }
        } catch (error) {
          throw sdkError(error);
        }
      },

      async delete(key) {
        try {
          await client.send(
            new DeleteObjectCommand({ Bucket: bucket, Key: key }),
          );
        } catch (error) {
          throw sdkError(error);
        }
      },

      async deleteMany(keys) {
        try {
          const { Errors } = await client.send(
            new DeleteObjectsCommand({
              Bucket: bucket,
              Delete: { Objects: keys.map((Key) => ({ Key })) },
            }),
          );
          // S3 can return HTTP 200 with per-key failures.
          if (Errors?.length) throw new ObjectStoreError('backend');
        } catch (error) {
          throw sdkError(error);
        }
      },
    },
    options.maxObjectBytes,
  );
  return { store, client };
}

export function objectStoreFromEnv(
  env: NodeJS.ProcessEnv,
  bucket: 'media' | 'imports',
): ObjectStore {
  const {
    TACTUS_S3_ENDPOINT: endpoint,
    TACTUS_S3_REGION: region,
    TACTUS_S3_ACCESS_KEY_ID: accessKeyId,
    TACTUS_S3_SECRET_ACCESS_KEY: secretAccessKey,
    TACTUS_S3_BUCKET_IMPORTS: imports = env.TACTUS_S3_IMPORTS_BUCKET,
    TACTUS_S3_BUCKET_MEDIA: media = env.TACTUS_S3_MEDIA_BUCKET,
  } = env;
  if (!endpoint) throw new Error('Missing TACTUS_S3_ENDPOINT');
  if (!region) throw new Error('Missing TACTUS_S3_REGION');
  if (!accessKeyId) throw new Error('Missing TACTUS_S3_ACCESS_KEY_ID');
  if (!secretAccessKey) throw new Error('Missing TACTUS_S3_SECRET_ACCESS_KEY');
  const selected = bucket === 'imports' ? imports : media;
  if (!selected) {
    throw new Error(
      bucket === 'imports'
        ? 'Missing TACTUS_S3_BUCKET_IMPORTS'
        : 'Missing TACTUS_S3_BUCKET_MEDIA',
    );
  }
  return createS3ObjectStore({
    endpoint,
    region,
    accessKeyId,
    secretAccessKey,
    bucket: selected,
  });
}
