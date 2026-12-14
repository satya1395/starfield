import { HTTPException } from "hono/http-exception";

export const notFound = (message = "Not found") => new HTTPException(404, { message });
export const unauthorized = (message = "Sign in required") => new HTTPException(401, { message });
export const forbidden = (message = "You do not have access to this resource") =>
  new HTTPException(403, { message });
export const badRequest = (message: string) => new HTTPException(400, { message });
/** The request is well formed but the current state refuses it (the last owner, for example). */
export const conflict = (message: string) => new HTTPException(409, { message });
/** The client speaks a protocol version this API no longer serves. */
export const upgradeRequired = (message: string) => new HTTPException(426, { message });
/** A feature that is planned but not built yet: say so instead of pretending to succeed. */
export const notImplemented = (message: string) => new HTTPException(501, { message });
