import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isInternalAddress,
  type OutboundRequest,
  postJson,
  type ResolvedAddress,
  setOutboundForTests,
} from "./outbound";

/** Alert delivery to user-supplied URLs: what may be reached, and what comes back. No network. */

const PUBLIC: ResolvedAddress = { address: "93.184.215.14", family: 4 };

function fake(answers: Record<string, ResolvedAddress[]>, status = 200) {
  const sent: OutboundRequest[] = [];
  setOutboundForTests({
    resolve: async (host) => {
      const a = answers[host];
      if (!a) throw new Error("ENOTFOUND");
      return a;
    },
    send: async (req) => {
      sent.push(req);
      return status;
    },
  });
  return sent;
}

afterEach(() => setOutboundForTests(null));

describe("isInternalAddress", () => {
  it.each([
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "127.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:10.0.0.1",
    "::ffff:169.254.169.254",
    "not-an-ip",
  ])("refuses %s", (ip) => {
    expect(isInternalAddress(ip)).toBe(true);
  });

  it.each(["93.184.215.14", "8.8.8.8", "2606:4700:4700::1111"])("allows %s", (ip) => {
    expect(isInternalAddress(ip)).toBe(false);
  });
});

describe("postJson", () => {
  it("sends to a public host, connecting to the address it checked", async () => {
    const sent = fake({ "hooks.example.com": [PUBLIC] });
    await postJson("https://hooks.example.com/in", { a: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.address).toEqual(PUBLIC);
    expect(sent[0]?.url.hostname).toBe("hooks.example.com");
    expect(sent[0]?.body).toBe('{"a":1}');
  });

  it("refuses http, credentials in the URL, and malformed URLs", async () => {
    const sent = fake({ "hooks.example.com": [PUBLIC] });
    await expect(postJson("http://hooks.example.com/in", {})).rejects.toThrow(/only https/);
    await expect(postJson("https://u:p@hooks.example.com/in", {})).rejects.toThrow(/credentials/);
    await expect(postJson("not a url", {})).rejects.toThrow(/valid URL/);
    expect(sent).toHaveLength(0);
  });

  it("refuses the cloud metadata endpoint and internal addresses, by IP or by name", async () => {
    const sent = fake({
      "169.254.169.254": [{ address: "169.254.169.254", family: 4 }],
      "internal.acme.com": [{ address: "10.0.0.5", family: 4 }],
    });
    await expect(postJson("https://169.254.169.254/latest/meta-data", {})).rejects.toThrow(
      /internal address/,
    );
    await expect(postJson("https://internal.acme.com/hook", {})).rejects.toThrow(
      /internal address/,
    );
    expect(sent).toHaveLength(0);
  });

  it("refuses a name when any of its addresses is internal", async () => {
    const sent = fake({
      "mixed.example.com": [PUBLIC, { address: "127.0.0.1", family: 4 }],
    });
    await expect(postJson("https://mixed.example.com/hook", {})).rejects.toThrow(
      /internal address/,
    );
    expect(sent).toHaveLength(0);
  });

  it("keeps a channel to its service's hosts", async () => {
    const sent = fake({ "hooks.slack.com": [PUBLIC], "evil.example.com": [PUBLIC] });
    const slack = { allowedHosts: ["hooks.slack.com"] };
    await postJson("https://hooks.slack.com/services/T0/B0/test-only", {}, slack);
    await expect(postJson("https://evil.example.com/x", {}, slack)).rejects.toThrow(
      /only hooks.slack.com/,
    );
    await expect(postJson("https://hooks.slack.com.evil.example.com/x", {}, slack)).rejects.toThrow(
      /only hooks.slack.com/,
    );
    expect(sent).toHaveLength(1);
  });

  it("treats a redirect as a failure instead of following it", async () => {
    const sent = fake({ "hooks.example.com": [PUBLIC] }, 302);
    await expect(postJson("https://hooks.example.com/in", {})).rejects.toThrow(
      /redirects are not followed/,
    );
    expect(sent).toHaveLength(1);
  });

  it("reports only the status of a failed delivery", async () => {
    fake({ "hooks.example.com": [PUBLIC] }, 500);
    await expect(postJson("https://hooks.example.com/in", {})).rejects.toThrow(/^HTTP 500$/);
  });

  it("lets an operator allow a named internal host", async () => {
    process.env.ALERT_ALLOWED_PRIVATE_HOSTS = "alerts.internal.acme.com";
    vi.resetModules();
    const mod = await import("./outbound");
    const sent: OutboundRequest[] = [];
    mod.setOutboundForTests({
      resolve: async () => [{ address: "10.0.0.7", family: 4 }],
      send: async (req) => {
        sent.push(req);
        return 204;
      },
    });
    await mod.postJson("https://alerts.internal.acme.com/hook", {});
    await expect(mod.postJson("https://other.internal.acme.com/hook", {})).rejects.toThrow(
      /internal address/,
    );
    expect(sent).toHaveLength(1);
    mod.setOutboundForTests(null);
    delete process.env.ALERT_ALLOWED_PRIVATE_HOSTS;
    vi.resetModules();
  });
});

describe("the delivery deadline", () => {
  it("gives up on a server that never finishes answering", async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      setOutboundForTests({
        resolve: async () => [PUBLIC],
        // A server that trickles its answer: the request only ends when the deadline aborts it.
        send: (req) =>
          new Promise<number>((_, reject) =>
            req.signal.addEventListener("abort", () => {
              aborted = true;
              reject(new Error("aborted"));
            }),
          ),
      });
      const delivery = postJson("https://hooks.example.com/x", {});
      const outcome = expect(delivery).rejects.toThrow(/no complete response within 10 s/);
      await vi.advanceTimersByTimeAsync(10_000);
      await outcome;
      expect(aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("covers a name lookup that hangs", async () => {
    vi.useFakeTimers();
    try {
      setOutboundForTests({
        resolve: () => new Promise(() => {}),
        send: async () => 200,
      });
      const delivery = postJson("https://hooks.example.com/x", {});
      const outcome = expect(delivery).rejects.toThrow(/no complete response within 10 s/);
      await vi.advanceTimersByTimeAsync(10_000);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });
});
