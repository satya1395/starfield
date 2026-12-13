import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { getDb, schema } from "../db";
import { env, isProd } from "../env";

const COOKIE = "starfield_session";
const TTL_MS = 14 * 86_400_000;

export async function createSession(c: Context, userId: string) {
  const db = getDb();
  const [row] = await db
    .insert(schema.sessions)
    .values({ userId, expiresAt: new Date(Date.now() + TTL_MS) })
    .returning();
  if (!row) throw new Error("session insert failed");
  await setSignedCookie(c, COOKIE, row.id, env.SESSION_SECRET, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isProd,
    path: "/",
    maxAge: TTL_MS / 1000,
  });
  return row;
}

export async function destroySession(c: Context) {
  const id = await getSignedCookie(c, env.SESSION_SECRET, COOKIE);
  if (id) await getDb().delete(schema.sessions).where(eq(schema.sessions.id, id));
  deleteCookie(c, COOKIE, { path: "/" });
}

/** Resolves the signed cookie to a user, or null. */
export async function currentUser(c: Context) {
  const id = await getSignedCookie(c, env.SESSION_SECRET, COOKIE);
  if (!id) return null;
  const db = getDb();
  const [row] = await db
    .select({ session: schema.sessions, user: schema.users })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(eq(schema.sessions.id, id))
    .limit(1);
  if (!row || row.session.expiresAt < new Date()) return null;
  return row.user;
}
