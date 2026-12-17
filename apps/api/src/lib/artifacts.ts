import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { env } from "../env";

/** ARTIFACTS_DIR is repo-relative in dev and may be absolute in containers. */
const localRoot = () =>
  env.ARTIFACTS_DIR.startsWith("/")
    ? env.ARTIFACTS_DIR
    : resolve(process.cwd(), "../..", env.ARTIFACTS_DIR);

export interface ArtifactStore {
  put(key: string, body: ReadableStream<Uint8Array> | Buffer): Promise<number>;
  get(key: string): Promise<Readable | null>;
}

/** Files under ARTIFACTS_DIR/<key>. Used locally and in tests. */
class LocalStore implements ArtifactStore {
  private root = localRoot();
  async put(key: string, body: ReadableStream<Uint8Array> | Buffer) {
    const file = resolve(this.root, key);
    await mkdir(dirname(file), { recursive: true });
    if (Buffer.isBuffer(body)) {
      await pipeline(Readable.from(body), createWriteStream(file));
    } else {
      await pipeline(
        Readable.fromWeb(body as import("node:stream/web").ReadableStream),
        createWriteStream(file),
      );
    }
    return statSync(file).size;
  }
  async get(key: string) {
    const file = resolve(this.root, key);
    return existsSync(file) ? createReadStream(file) : null;
  }
}

/** S3 store: the SDK is loaded lazily so local dev never requires it; one client is reused. */
class S3Store implements ArtifactStore {
  private client: Promise<import("@aws-sdk/client-s3").S3Client> | undefined;
  private s3() {
    this.client ??= import("@aws-sdk/client-s3").then((m) => new m.S3Client({}));
    return this.client;
  }
  /**
   * Streams the body to S3 in parts (multipart upload), so a large artifact never sits whole in
   * the API's memory; the size is counted as the bytes pass through.
   */
  async put(key: string, body: ReadableStream<Uint8Array> | Buffer) {
    const { Upload } = await import("@aws-sdk/lib-storage");
    let size = 0;
    let stream: Buffer | Readable;
    if (Buffer.isBuffer(body)) {
      size = body.length;
      stream = body;
    } else {
      // Counts bytes as the uploader pulls them. Nothing flows until it reads, so no chunk can
      // pass before the S3 client has loaded.
      const counter = new Transform({
        transform(chunk: Buffer, _enc, done) {
          size += chunk.length;
          done(null, chunk);
        },
      });
      // `pipeline`, unlike `.pipe()`, passes a failure either way: a runner that disconnects
      // fails this upload (the uploader reads the error from `counter`) instead of leaving an
      // unhandled stream error that would stop the API, and a failed upload stops reading the
      // request. The outcome is reported by the upload, so the pipeline's own promise is ignored.
      pipeline(
        Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>),
        counter,
      ).catch(() => {});
      stream = counter;
    }
    await new Upload({
      client: await this.s3(),
      params: { Bucket: env.ARTIFACTS_BUCKET, Key: key, Body: stream },
    }).done();
    return size;
  }
  async get(key: string) {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const out = await (await this.s3()).send(
      new GetObjectCommand({ Bucket: env.ARTIFACTS_BUCKET, Key: key }),
    );
    return out.Body
      ? Readable.fromWeb(
          out.Body.transformToWebStream() as import("node:stream/web").ReadableStream,
        )
      : null;
  }
}

let store: ArtifactStore | undefined;
export function artifactStore(): ArtifactStore {
  if (!store) {
    store = env.ARTIFACTS_BUCKET ? new S3Store() : new LocalStore();
    if (!env.ARTIFACTS_BUCKET) mkdirSync(localRoot(), { recursive: true });
  }
  return store;
}

export const artifactKey = (workspace: string, runId: string, name: string) =>
  `${workspace}/${runId}/${name}`;

/** A stored artifact as text, or null when the store does not have it. */
export async function artifactText(key: string): Promise<string | null> {
  const body = await artifactStore().get(key);
  if (!body) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}
