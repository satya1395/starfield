import { setupWorker } from "msw/browser";
import { handlers } from "./handlers";

/**
 * Every endpoint is served by the API since step 5b, so the worker is only used for the
 * all-mocked mode (VITE_API_MOCK=true): demos and UI work without a database.
 */
export function createWorker() {
  return setupWorker(...handlers);
}
