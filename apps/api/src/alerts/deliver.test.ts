import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setOutboundForTests } from "../lib/outbound";
import { type AlertMessage, deliver } from "./deliver";

/**
 * What each channel kind is sent, with the network and the secret store replaced: the link's
 * wording in Slack and PagerDuty, and the delivery key.
 */
vi.mock("../lib/secrets", () => ({
  resolveSecret: async (arn: string) =>
    arn === "slack"
      ? { webhookUrl: "https://hooks.slack.com/services/T0/B0/x" }
      : arn === "pagerduty"
        ? { routingKey: "rk" }
        : null,
}));

const sent: Record<string, unknown>[] = [];
beforeEach(() => {
  sent.length = 0;
  setOutboundForTests({
    resolve: async () => [{ address: "93.184.215.14", family: 4 }],
    send: async (req) => {
      sent.push(JSON.parse(req.body));
      return 200;
    },
  });
});
afterEach(() => setOutboundForTests(null));

const msg: AlertMessage = {
  severity: "error",
  title: "gross_sales went from Healthy to Old data",
  body: "stg_orders failed.",
  url: "https://app.example.com/w/acme/p/shop/metrics?env=prod&metric=gross_sales",
  linkText: "Open metric",
  project: "Shop",
  rule: "Metric errors",
  key: "shop:metric-errors:metric:prod:gross_sales",
};
const channel = (kind: string) => ({ kind, name: kind, target: "", secretArn: kind });

describe("deliver", () => {
  it("links Slack and PagerDuty to the metric with the message's own wording", async () => {
    expect((await deliver(channel("slack"), msg)).ok).toBe(true);
    expect((await deliver(channel("pagerduty"), msg)).ok).toBe(true);
    expect(JSON.stringify(sent[0])).toContain(`<${msg.url}|Open metric>`);
    expect(sent[1]).toMatchObject({
      dedup_key: msg.key,
      links: [{ href: msg.url, text: "Open metric" }],
    });
  });

  it("says Open run when the message does not say otherwise", async () => {
    const { linkText: _linkText, ...runMsg } = msg;
    await deliver(channel("slack"), runMsg);
    await deliver(channel("pagerduty"), runMsg);
    expect(JSON.stringify(sent[0])).toContain(`<${msg.url}|Open run>`);
    expect(sent[1]).toMatchObject({ links: [{ href: msg.url, text: "Open run" }] });
  });
});
