import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The S3 store streams uploads: every byte the runner sent must reach S3, and the size it reports
 * must match. A fake uploader stands in for S3 and starts reading only after a delay, the way the
 * real one does while its client loads. No network.
 */

const received: Buffer[] = [];

afterEach(() => {
  received.length = 0;
  vi.doUnmock("@aws-sdk/lib-storage");
  vi.doUnmock("@aws-sdk/client-s3");
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function s3Store() {
  vi.stubEnv("ARTIFACTS_BUCKET", "artifacts-test");
  vi.resetModules();
  vi.doMock("@aws-sdk/client-s3", () => ({ S3Client: class {} }));
  vi.doMock("@aws-sdk/lib-storage", () => ({
    Upload: class {
      constructor(private opts: { params: { Body: AsyncIterable<Buffer> | Buffer } }) {}
      async done() {
        await new Promise((r) => setTimeout(r, 50));
        const body = this.opts.params.Body;
        if (Buffer.isBuffer(body)) received.push(body);
        else for await (const chunk of body) received.push(Buffer.from(chunk));
      }
    },
  }));
  const { artifactStore } = await import("./artifacts");
  return artifactStore();
}

const streamOf = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
      controller.close();
    },
  });

describe("S3 artifact store", () => {
  it("uploads every byte of a streamed body and reports its size", async () => {
    const store = await s3Store();
    const chunks = Array.from({ length: 50 }, (_, i) => `chunk-${i};`);
    const size = await store.put("ws/run/logs.txt", streamOf(chunks));
    const body = Buffer.concat(received).toString();
    expect(body).toBe(chunks.join(""));
    expect(size).toBe(Buffer.byteLength(body));
  });

  it("fails the upload, not the process, when the runner disconnects mid-stream", async () => {
    const store = await s3Store();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("partial;"));
      },
      pull(controller) {
        controller.error(new Error("socket hang up"));
      },
    });
    await expect(store.put("ws/run/logs.txt", body)).rejects.toThrow("socket hang up");
  });

  it("uploads a buffered body as it is", async () => {
    const store = await s3Store();
    const size = await store.put("ws/run/manifest.json", Buffer.from('{"nodes":{}}'));
    expect(Buffer.concat(received).toString()).toBe('{"nodes":{}}');
    expect(size).toBe(12);
  });
});
