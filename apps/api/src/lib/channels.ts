import { env } from "../env";
import { unquote } from "./connections";

/**
 * Alert-channel credentials, stored the same way warehouse credentials are: the row keeps only a
 * reference (`channels.secret_arn`), the value goes to the secret store through `storeSecret`.
 * The shape is the one `deliver()` reads back and the one OPERATIONS.md documents.
 */

/** The secret key a kind delivers with, or null for kinds that need no credential. */
export function channelSecretKey(kind: string): "webhookUrl" | "routingKey" | "token" | null {
  switch (kind) {
    case "slack":
      return "webhookUrl";
    case "pagerduty":
      return "routingKey";
    case "webhook":
      return "token";
    default:
      // email addresses the channel name; github and teams are not wired up.
      return null;
  }
}

/** What an operator types the credential into, per kind (also the web form's label). */
export function channelSecretLabel(kind: string): string | null {
  switch (kind) {
    case "slack":
      return "Webhook URL";
    case "pagerduty":
      return "Routing key";
    case "webhook":
      return "Bearer token";
    default:
      return null;
  }
}

/**
 * The credential to store for a channel, keyed for its kind. Empty when the kind needs none or
 * nothing was typed. Pasted values lose their surrounding quotes and whitespace exactly as
 * connection secrets do (`unquote`): a Slack URL pasted from `url='…'` once kept the apostrophe.
 */
export function channelSecrets(kind: string, secret?: string): Record<string, string> {
  const key = channelSecretKey(kind);
  const cleaned = typeof secret === "string" ? unquote(secret) : "";
  return key && cleaned ? { [key]: cleaned } : {};
}

/** Same naming scheme as connections: `<prefix>/<workspace-slug>/<channel-slug>`. */
export function channelSecretRef(workspaceSlug: string, channelSlug: string): string {
  return `${env.SECRETS_PREFIX}/${workspaceSlug}/${channelSlug}`;
}
