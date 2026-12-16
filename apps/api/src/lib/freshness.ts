import { minutes } from "@starfield/fixtures";

export type FreshnessState = "fresh" | "stale" | "error";

/** A stored source, as far as judging its freshness goes. */
export interface SourceAge {
  lagMinutes: number;
  warnAfter: string;
  errorAfter: string;
  /** g/w/f, oldest → newest: the last character is how the latest check went. */
  history: string;
}

/**
 * True when the latest check did not end well: dbt could not read the source, or found it past its
 * error threshold. A check that could not read the source has no age to report, so `lagMinutes`
 * still holds the one from before (or zero for a new source) and must not be trusted on its own.
 */
export const lastCheckFailed = (s: Pick<SourceAge, "history">) => s.history.endsWith("f");

/** How a source stands now: its latest check first, then its age against its own thresholds. */
export const freshnessOf = (s: SourceAge): FreshnessState =>
  lastCheckFailed(s) || s.lagMinutes >= minutes(s.errorAfter)
    ? "error"
    : s.lagMinutes >= minutes(s.warnAfter)
      ? "stale"
      : "fresh";
