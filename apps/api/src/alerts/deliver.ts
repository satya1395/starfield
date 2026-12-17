import { env } from "../env";
import { postJson } from "../lib/outbound";
import { resolveSecret } from "../lib/secrets";

export type AlertMessage = {
  severity: "error" | "warning" | "info";
  title: string;
  body: string;
  /** Absolute link in the web app: the run, or for a metric alert the metric. */
  url: string;
  /** What the link says in Slack and PagerDuty; "Open run" when unset. */
  linkText?: string;
  project: string;
  rule: string;
  /** Stable key for de-duplication on the receiving side (PagerDuty dedup_key, webhook id). */
  key: string;
};

type Channel = { kind: string; name: string; target: string; secretArn: string };

export type DeliveryOutcome = { ok: boolean; detail: string };

// biome-ignore lint/suspicious/noExplicitAny: SDK type only exists after the lazy import.
let ses: any = null;

/** Where each known service may be reached; generic webhooks may go to any public host. */
const SLACK_HOSTS = ["hooks.slack.com"];
const PAGERDUTY_URL = "https://events.pagerduty.com/v2/enqueue";

const secretString = (secret: Record<string, unknown> | null, ...keys: string[]) => {
  for (const k of keys) {
    const v = secret?.[k];
    if (typeof v === "string" && v) return v;
  }
  return null;
};

/**
 * Delivers one alert to one channel. Never throws: the outcome is recorded by the caller.
 * Channel secrets (webhook URLs, routing keys) come from `channels.secret_arn`; the row itself
 * holds only the reference.
 */
export async function deliver(channel: Channel, msg: AlertMessage): Promise<DeliveryOutcome> {
  try {
    const secret = await resolveSecret(channel.secretArn).catch(() => null);
    switch (channel.kind) {
      case "slack": {
        const url = secretString(secret, "webhookUrl", "url");
        if (!url) return { ok: false, detail: "no Slack webhook URL configured for this channel" };
        const emoji = msg.severity === "error" ? "🔴" : msg.severity === "warning" ? "🟠" : "🔵";
        await postJson(
          url,
          {
            text: `${emoji} ${msg.title}`,
            blocks: [
              {
                type: "section",
                text: { type: "mrkdwn", text: `${emoji} *${msg.title}*\n${msg.body}` },
              },
              {
                type: "context",
                elements: [
                  {
                    type: "mrkdwn",
                    text: `${msg.project} · rule *${msg.rule}* · <${msg.url}|${msg.linkText ?? "Open run"}>`,
                  },
                ],
              },
            ],
          },
          { allowedHosts: SLACK_HOSTS },
        );
        return { ok: true, detail: `posted to ${channel.name}` };
      }
      case "pagerduty": {
        const routingKey = secretString(secret, "routingKey", "integrationKey");
        if (!routingKey) return { ok: false, detail: "no PagerDuty routing key configured" };
        await postJson(
          PAGERDUTY_URL,
          {
            routing_key: routingKey,
            event_action: "trigger",
            dedup_key: msg.key,
            payload: {
              summary: msg.title,
              source: `starfield/${msg.project}`,
              severity:
                msg.severity === "error"
                  ? "error"
                  : msg.severity === "warning"
                    ? "warning"
                    : "info",
              custom_details: { body: msg.body, rule: msg.rule },
            },
            links: [{ href: msg.url, text: msg.linkText ?? "Open run" }],
          },
          { allowedHosts: ["events.pagerduty.com"] },
        );
        return { ok: true, detail: `triggered ${channel.name}` };
      }
      case "webhook": {
        const url = secretString(secret, "url", "webhookUrl") ?? channel.target;
        const headers: Record<string, string> = {};
        const token = secretString(secret, "token", "bearer");
        if (token) headers.authorization = `Bearer ${token}`;
        // The payload keeps its documented fields; the link's wording is for chat tools only.
        const { linkText: _linkText, ...payload } = msg;
        await postJson(
          url,
          { id: msg.key, ...payload, sentAt: new Date().toISOString() },
          { headers },
        );
        // The host only: a webhook URL can carry a token in its path or query.
        return { ok: true, detail: `posted to ${new URL(url).hostname}` };
      }
      case "email": {
        const to = channel.name;
        if (!/^[^\s@]+@[^\s@]+$/.test(to))
          return { ok: false, detail: "channel name is not an email" };
        if (env.EMAIL_FROM) {
          const { SendEmailCommand, SESv2Client } = await import("@aws-sdk/client-sesv2");
          ses = ses ?? new SESv2Client({});
          await ses.send(
            new SendEmailCommand({
              FromEmailAddress: env.EMAIL_FROM,
              Destination: { ToAddresses: [to] },
              Content: {
                Simple: {
                  Subject: { Data: `[${msg.severity}] ${msg.title}` },
                  Body: {
                    Text: {
                      Data: `${msg.body}\n\nProject: ${msg.project}\nRule: ${msg.rule}\n${msg.url}`,
                    },
                  },
                },
              },
            }),
          );
          return { ok: true, detail: `sent to ${to}` };
        }
        // No transport configured (local dev): the API log notes that an email would have gone out,
        // and nothing else from the message, so no run details or links end up in logs.
        console.info(
          `[alerts] email → ${to} (${msg.severity}, rule ${msg.rule}); no EMAIL_FROM set`,
        );
        return { ok: true, detail: `logged for ${to} (set EMAIL_FROM to send via SES)` };
      }
      default:
        return { ok: false, detail: `${channel.kind} delivery is not wired yet` };
    }
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}
