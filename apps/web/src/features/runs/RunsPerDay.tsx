import type { RunsPage } from "@starfield/contracts";

/** Stacked bars: succeeded / warning / failed per day. Text summary lives in the tiles. */
export function RunsPerDay({ data }: { data: RunsPage["perDay"] }) {
  const max = Math.max(1, ...data.map((d) => d.ok + d.warn + d.fail));
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-3 text-sm">
        <span className="font-medium">Runs per day</span>
        <span className="flex-1" />
        <Legend color="bg-ok" label="Succeeded" />
        <Legend color="bg-warn" label="Warning" />
        <Legend color="bg-err" label="Failed" />
      </div>
      <ol className="flex h-[56px] items-end gap-2" aria-label="Runs per day">
        {data.map((d) => {
          const total = d.ok + d.warn + d.fail;
          return (
            <li
              key={d.day}
              className="flex h-full flex-1 flex-col justify-end"
              title={`${d.day}: ${d.ok} succeeded, ${d.warn} warnings, ${d.fail} failed`}
            >
              {/* One stack, rounded at its top only, square on the baseline; failed sits on top. */}
              <span
                className="flex flex-col overflow-hidden rounded-t-xs"
                style={{ height: `${(total / max) * 100}%` }}
              >
                <span className="block bg-err" style={{ flexGrow: d.fail }} />
                <span className="block bg-warn" style={{ flexGrow: d.warn }} />
                <span className="block bg-ok" style={{ flexGrow: d.ok }} />
              </span>
              <span className="sr-only">{total} runs</span>
            </li>
          );
        })}
      </ol>
      <ol className="flex gap-2 text-2xs text-fg-subtle" aria-hidden>
        {data.map((d) => (
          <li key={d.day} className="flex-1 truncate text-center">
            {d.day}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1 text-xs text-fg-muted">
      <span className={`inline-block size-2 rounded-xs ${color}`} aria-hidden />
      {label}
    </span>
  );
}
