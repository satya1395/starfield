import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { env } from "../env";

/**
 * The only way starfield sends a request to a URL a user typed (alert channels). A workspace admin
 * chooses those URLs, so without these rules the API could be used to reach services inside the
 * network it runs in, including the cloud metadata endpoint (server-side request forgery):
 *
 * - HTTPS only, and a fixed host list where the service is known (`allowedHosts`).
 * - The host is resolved first; every address it resolves to must be public. The connection then
 *   goes to the address that was checked, so DNS cannot answer differently between the check and
 *   the request (rebinding).
 * - Redirects are not followed; a 3xx is a failed delivery.
 * - One deadline covers the whole delivery: name lookup, connecting, and reading the response. A
 *   server that answers one byte at a time cannot hold a delivery (and the alert evaluation's
 *   database connection) open past it.
 * - Only the status code comes back. The response body is read up to a cap and discarded, so a
 *   delivery can never be used to read an internal page.
 *
 * An operator can allow named internal hosts with ALERT_ALLOWED_PRIVATE_HOSTS (comma-separated
 * host names). Workspace admins cannot change it.
 */

const TIMEOUT_MS = 8000;
/** The whole delivery, start to finish. */
const DEADLINE_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64, maps onto IPv4
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const)
  blocked.addSubnet(net, prefix, "ipv6");

/** True when an address is anything but a public unicast address. */
export function isInternalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 6) {
    // An IPv4 address written as IPv6 (::ffff:10.0.0.1) is judged as the IPv4 address.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped?.[1]) return blocked.check(mapped[1], "ipv4");
    return blocked.check(address, "ipv6");
  }
  return blocked.check(address, "ipv4");
}

export type ResolvedAddress = { address: string; family: number };
type Resolver = (host: string) => Promise<ResolvedAddress[]>;
export type OutboundRequest = {
  url: URL;
  /** The checked address the connection must go to. */
  address: ResolvedAddress;
  body: string;
  headers: Record<string, string>;
  /** Aborted at the delivery's deadline; the sender must stop and reject. */
  signal: AbortSignal;
};
type Sender = (req: OutboundRequest) => Promise<number>;

const dnsResolver: Resolver = async (host) => {
  if (isIP(host)) return [{ address: host, family: isIP(host) }];
  return lookup(host, { all: true, verbatim: true });
};

/** Sends over HTTPS to the checked address, keeping the host name for TLS and the Host header. */
const httpsSender: Sender = ({ url, address, body, headers, signal }) =>
  new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: { ...headers, "content-length": Buffer.byteLength(body).toString() },
        timeout: TIMEOUT_MS,
        // Destroys the request and its response when the deadline passes.
        signal,
        // Always the checked address. Node asks for a list when it races IPv4 and IPv6.
        lookup: (_host, opts, cb) =>
          (opts as { all?: boolean }).all
            ? (cb as unknown as (e: null, a: ResolvedAddress[]) => void)(null, [address])
            : cb(null, address.address, address.family),
      },
      (res) => {
        let read = 0;
        res.on("data", (chunk: Buffer) => {
          read += chunk.length;
          if (read > MAX_RESPONSE_BYTES) res.destroy();
        });
        res.on("close", () => resolve(res.statusCode ?? 0));
        res.on("error", () => resolve(res.statusCode ?? 0));
      },
    );
    req.on("timeout", () => req.destroy(new Error(`no response within ${TIMEOUT_MS / 1000} s`)));
    req.on("error", reject);
    req.end(body);
  });

let resolver: Resolver = dnsResolver;
let sender: Sender = httpsSender;

/** Tests replace name resolution and the network; neither reaches the internet. */
export function setOutboundForTests(o: { resolve?: Resolver; send?: Sender } | null): void {
  resolver = o?.resolve ?? dnsResolver;
  sender = o?.send ?? httpsSender;
}

const operatorAllowed = () =>
  env.ALERT_ALLOWED_PRIVATE_HOSTS.split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

const hostMatches = (host: string, allowed: string) =>
  host === allowed || host.endsWith(`.${allowed}`);

/**
 * POSTs JSON to a user-supplied URL under the rules above. Throws an Error whose message is safe
 * to show an admin: it never contains the response body or anything read from the destination.
 */
export async function postJson(
  rawUrl: string,
  payload: unknown,
  opts: { allowedHosts?: string[]; headers?: Record<string, string> } = {},
): Promise<void> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("not a valid URL");
  }
  if (url.protocol !== "https:") throw new Error("only https URLs are allowed");
  if (url.username || url.password) throw new Error("URLs with credentials are not allowed");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (opts.allowedHosts && !opts.allowedHosts.some((h) => hostMatches(host, h)))
    throw new Error(`only ${opts.allowedHosts.join(", ")} is allowed for this channel`);

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), DEADLINE_MS);
  try {
    return await deliver(url, host, payload, opts.headers, abort.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function deliver(
  url: URL,
  host: string,
  payload: unknown,
  headers: Record<string, string> | undefined,
  deadline: AbortSignal,
): Promise<void> {
  const late = new Promise<never>((_, reject) =>
    deadline.addEventListener("abort", () =>
      reject(new Error(`no complete response within ${DEADLINE_MS / 1000} s`)),
    ),
  );
  late.catch(() => {});
  let addresses: ResolvedAddress[];
  try {
    addresses = await Promise.race([resolver(host), late]);
  } catch (e) {
    if (deadline.aborted) throw e;
    throw new Error(`could not resolve ${host}`);
  }
  if (!addresses.length) throw new Error(`could not resolve ${host}`);
  const privateOk = operatorAllowed().includes(host);
  // Every answer must pass, not just the first: a name can return one public and one internal one.
  if (!privateOk && addresses.some((a) => isInternalAddress(a.address)))
    throw new Error(
      `${host} resolves to an internal address; an operator can allow it with ALERT_ALLOWED_PRIVATE_HOSTS`,
    );

  // Raced as well, so a sender that ignores the signal still cannot outlive the deadline.
  const status = await Promise.race([
    sender({
      url,
      address: addresses[0] as ResolvedAddress,
      body: JSON.stringify(payload),
      headers: { "content-type": "application/json", ...headers },
      signal: deadline,
    }),
    late,
  ]);
  if (status >= 300 && status < 400) throw new Error(`HTTP ${status}: redirects are not followed`);
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
}
