import { and, eq } from "drizzle-orm";
import { getDb, schema, withTenant } from "../db";
import type { Asked } from "./agentTools";
import type { TokenVars } from "./apiTokens";

/**
 * Records one call an agent made with a project token: a line in the workspace's audit log, and
 * what it asked in `agent_questions`, which the Agents and Metrics pages count. A call about
 * several metrics is one line and one question per metric, each with the health it was told.
 * Joins the caller's transaction, or runs in its own.
 */
export const recordAgentCall = (
  by: Pick<TokenVars, "token" | "project">,
  source: "MCP" | "API",
  tool: string,
  text: string,
  asked: Asked | Asked[],
) => withTenant(by.token.workspaceId, () => write(by, source, tool, text, asked));

async function write(
  { token, project }: Pick<TokenVars, "token" | "project">,
  source: "MCP" | "API",
  tool: string,
  text: string,
  asked: Asked | Asked[],
) {
  const db = getDb();
  // Hold the token for the rest of the transaction so a revoke waits and then nulls the question's
  // token_id (on delete set null). A revoke that committed first leaves no row: record it with
  // no token rather than failing the foreign key.
  const [held] = await db
    .select({ id: schema.apiTokens.id })
    .from(schema.apiTokens)
    .where(
      and(eq(schema.apiTokens.workspaceId, token.workspaceId), eq(schema.apiTokens.id, token.id)),
    )
    .for("key share");
  await db.insert(schema.auditEvents).values({
    workspaceId: token.workspaceId,
    actorLabel: `API token ${token.name}`,
    tag: "AGENT",
    text,
    projectSlug: project.slug,
    source,
  });
  await db.insert(schema.agentQuestions).values(
    [asked].flat().map((a) => ({
      workspaceId: token.workspaceId,
      projectId: project.id,
      tokenId: held?.id ?? null,
      agentName: token.name,
      tool,
      metric: a.metric ?? null,
      subject: a.subject ?? null,
      environmentSlug: a.environment?.slug ?? null,
      environmentName: a.environment?.name ?? null,
      outcome: a.outcome,
      warned: a.warned ?? false,
      held: a.held ?? false,
      detail: a.detail ?? null,
      sql: a.sql ?? null,
    })),
  );
}
