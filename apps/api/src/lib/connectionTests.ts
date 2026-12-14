import { eq } from "drizzle-orm";
import { afterCommit, getDb, schema } from "../db";
import { launchRunners } from "./launcher";
import { ago } from "./time";

type ConnectionRow = typeof schema.connections.$inferSelect;

export const toConnectionTest = (t: typeof schema.connectionTests.$inferSelect) => ({
  id: t.id,
  status: t.status as "queued" | "running" | "ok" | "fail",
  message: t.message,
  at: ago(t.finishedAt ?? t.createdAt),
});

/** Inserts a queued `dbt debug`, flags the connection as testing and starts a runner task. */
export async function queueConnectionTest(cn: ConnectionRow, requestedBy: string) {
  const db = getDb();
  const [t] = await db
    .insert(schema.connectionTests)
    .values({ workspaceId: cn.workspaceId, connectionId: cn.id, requestedBy })
    .returning();
  if (!t) throw new Error("Could not queue the connection test");
  await db
    .update(schema.connections)
    .set({ lastTestStatus: "testing", lastTestMessage: "", updatedAt: new Date() })
    .where(eq(schema.connections.id, cn.id));
  afterCommit(() => void launchRunners(`test-${cn.slug}`));
  return toConnectionTest(t);
}
