/**
 * How many calls an agent may make in a minute, so that one stuck in a loop cannot keep the API and
 * the metric compiler busy for everyone else.
 *
 * Counted per token on its own row, because the API runs as several tasks and each would otherwise
 * allow the full number. A window opens with a token's first call and lasts a minute. Only tool
 * calls count: an agent over its limit can still connect and list its tools.
 */

import { AGENT_CALLS_PER_MINUTE } from "@starfield/contracts";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema, withTenant } from "../db";
import { recordAgentCall } from "./agentLog";
import type { TokenVars } from "./apiTokens";
import { overridesOf } from "./plan";

const WINDOW_MS = 60_000;

export interface OverLimit {
  /** What to tell the agent. */
  message: string;
  retryAfterSeconds: number;
}

/**
 * Counts one call of `tool`, and says when it is over the token's limit: the caller then answers
 * with that instead of doing the work. The first refusal of a window is recorded like any call; the
 * rest are not, or the loop would fill the audit log. Call it outside `withTenant`: the row lock it
 * takes must not be held while the call runs.
 */
export async function countCall(
  by: TokenVars,
  source: "MCP" | "API",
  tool: string,
): Promise<OverLimit | null> {
  const limit = overridesOf(by.workspace).agentCallsPerMinute ?? AGENT_CALLS_PER_MINUTE;
  const now = new Date();
  const since = new Date(now.getTime() - WINDOW_MS);
  const { windowStartedAt: seen, windowCalls } = by.token;
  // Known to be over from the row the token was just checked with: refuse without another write.
  if (seen && seen > since && windowCalls > limit) return overLimit(limit, seen, now);

  const t = schema.apiTokens;
  const open = sql`${t.windowStartedAt} > ${since}`;
  const [row] = await withTenant(by.workspace.id, () =>
    getDb()
      .update(t)
      .set({
        windowStartedAt: sql`case when ${open} then ${t.windowStartedAt} else ${now} end`,
        windowCalls: sql`case when ${open} then ${t.windowCalls} + 1 else 1 end`,
      })
      .where(and(eq(t.id, by.token.id), eq(t.workspaceId, by.workspace.id)))
      .returning({ startedAt: t.windowStartedAt, calls: t.windowCalls }),
  );
  // No row: the token was revoked since it was checked, and this is its last call.
  if (!row?.startedAt || row.calls <= limit) return null;
  const over = overLimit(limit, row.startedAt, now);
  if (row.calls === limit + 1) {
    const detail = `Over the limit of ${limit} calls a minute; told to wait ${seconds(over.retryAfterSeconds)}`;
    await recordAgentCall(by, source, tool, `${tool}: ${detail}`, { outcome: "error", detail });
  }
  return over;
}

const seconds = (n: number) => (n === 1 ? "1 second" : `${n} seconds`);

function overLimit(limit: number, startedAt: Date, now: Date): OverLimit {
  const left = Math.ceil((startedAt.getTime() + WINDOW_MS - now.getTime()) / 1000);
  const retryAfterSeconds = Math.min(Math.max(left, 1), WINDOW_MS / 1000);
  return {
    retryAfterSeconds,
    message: `This token is over its limit of ${limit} calls a minute. Wait ${seconds(retryAfterSeconds)} before the next call. If you are repeating the same call, stop and tell your user.`,
  };
}
