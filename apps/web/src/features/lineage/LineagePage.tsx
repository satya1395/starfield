import type { LineageNode as LineageNodeData, NodeStatus } from "@starfield/contracts";
import {
  Button,
  Card,
  cn,
  EmptyState,
  LineageNode,
  MetaChip,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Spinner,
  type Status,
  StatusDot,
  toast,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Download, Play } from "lucide-react";
import { useMemo, useState } from "react";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { lineageQuery, modelDetailQuery, projectQuery, useRunModel } from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";
import { type Layout, layoutGraph, NODE_H, NODE_W, neighbourhood } from "./layout";
import { useOpenModel } from "./nav";

export type LineageScope = "all" | "upstream" | "downstream";
export type LineageColour = "result" | "materialization" | "coverage";

const dotOf: Record<NodeStatus, Status> = {
  ok: "ok",
  warn: "warn",
  fail: "err",
  skipped: "neutral",
  unknown: "neutral",
};

/** "table · 99 rows" — what the node is, and the one number that says it worked. */
function metaOf(n: LineageNodeData) {
  const rows = n.rows === null ? "" : ` · ${n.rows.toLocaleString()} rows`;
  return `${n.materialization}${rows}`;
}

function testsLabel(n: LineageNodeData) {
  const { passed, warned, failed } = n.tests;
  if (passed + warned + failed === 0) return undefined;
  return [passed ? `${passed} ✓` : "", warned ? `${warned} !` : "", failed ? `${failed} ✕` : ""]
    .filter(Boolean)
    .join(" ");
}

/** Colour-by switches what the dot means; the legend below the graph says which. */
function toneFor(n: LineageNodeData, colour: LineageColour): Status {
  if (colour === "result") return dotOf[n.status];
  if (colour === "coverage") return n.hasTests ? "ok" : "warn";
  return n.materialization === "table"
    ? "ok"
    : n.materialization === "incremental"
      ? "warn"
      : "neutral";
}

const legends: Record<LineageColour, { tone: Status; label: string; hollow?: boolean }[]> = {
  result: [
    { tone: "ok", label: "Built, tests pass" },
    { tone: "warn", label: "Built, test warning" },
    { tone: "err", label: "Failed" },
    { tone: "neutral", label: "Skipped", hollow: true },
  ],
  materialization: [
    { tone: "ok", label: "table" },
    { tone: "warn", label: "incremental" },
    { tone: "neutral", label: "view · seed · source" },
  ],
  coverage: [
    { tone: "ok", label: "Has tests" },
    { tone: "warn", label: "No tests" },
  ],
};

export function LineagePage({
  workspace,
  project,
  env,
  selected,
  scope,
  colour,
  onSearch,
}: {
  workspace: string;
  project: string;
  env: string;
  selected: string | null;
  scope: LineageScope;
  colour: LineageColour;
  onSearch: (patch: {
    model?: string | null;
    scope?: LineageScope;
    colour?: LineageColour;
  }) => void;
}) {
  const { data } = useSuspenseQuery(lineageQuery(workspace, project, env));
  const { data: detail } = useSuspenseQuery(projectQuery(workspace, project));
  // Queuing a build from the selection panel needs requireProjectRole "developer" on the API
  // (models.ts POST .../models/:model/run); a viewer only reads.
  const canEdit = useCanEdit(workspace, project);
  const openModel = useOpenModel(workspace, project);
  const [zoom, setZoom] = useState(1);
  const [find, setFind] = useState("");
  const envName = detail.environments.find((e) => e.slug === env)?.name ?? env;

  const graph = useMemo(() => layoutGraph(data), [data]);
  const keep = useMemo(
    () => neighbourhood(data.edges, selected, scope),
    [data.edges, selected, scope],
  );
  const needle = find.trim().toLowerCase();
  const matches = useMemo(
    () => (needle ? graph.nodes.filter((n) => n.id.toLowerCase().includes(needle)) : []),
    [graph.nodes, needle],
  );

  if (data.nodes.length === 0)
    return (
      <>
        <PageHeader title="Lineage" meta={<span className="text-fg-subtle">{envName}</span>} />
        <Card>
          <EmptyState
            title="No graph yet."
            description="The graph is read from the manifest dbt writes. Run a job with artifacts enabled in this project and the models, seeds and sources will appear here."
          />
        </Card>
      </>
    );

  const { counts } = data;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const parts = [
    plural(counts.nodes, "node"),
    plural(counts.models, "model"),
    counts.seeds ? plural(counts.seeds, "seed") : "",
    counts.snapshots ? plural(counts.snapshots, "snapshot") : "",
    counts.sources ? plural(counts.sources, "source") : "",
  ].filter(Boolean);

  return (
    <>
      <PageHeader
        title="Lineage"
        actions={
          <Button size="xl" onClick={() => exportSvg(graph, colour)}>
            <Download className="size-4" aria-hidden /> Export SVG
          </Button>
        }
        meta={
          <span className="text-fg-subtle">
            {parts.join(" · ")} ·{" "}
            {data.lastRun
              ? `as built by #${data.lastRun.number}, ${data.lastRun.when}`
              : `no finished run in ${envName} yet`}
          </span>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          value={find}
          onValueChange={setFind}
          placeholder="Focus a model…"
          aria-label="Focus a model"
          className="w-[240px]"
        />
        <SegmentedControl<LineageScope>
          aria-label="Graph scope"
          value={scope}
          onValueChange={(v) => onSearch({ scope: v })}
          options={[
            { value: "all", label: "Whole project" },
            { value: "upstream", label: "+model" },
            { value: "downstream", label: "model+" },
          ]}
        />
        <span className="mx-1 h-5 w-px bg-border" />
        <span className="text-sm text-fg-muted">Colour by</span>
        <div role="group" aria-label="Colour by" className="flex gap-1.5">
          {(
            [
              ["result", "Last result"],
              ["materialization", "Materialization"],
              ["coverage", "Test coverage"],
            ] as [LineageColour, string][]
          ).map(([v, label]) => (
            <Button
              key={v}
              size="sm"
              variant="secondary"
              aria-pressed={colour === v}
              className={cn(
                "rounded-[8px]",
                colour === v && "border-dashed border-border-strong bg-selected",
              )}
              onClick={() => onSearch({ colour: v })}
            >
              {label}
            </Button>
          ))}
        </div>
        <span className="flex-1" />
        <span className="text-sm text-fg-subtle">
          Click a node for details · <span className="font-mono">+model</span> /{" "}
          <span className="font-mono">model+</span> limit the graph to its neighbours · double-click
          to open it
        </span>
      </div>

      {needle ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          {matches.length === 0 ? (
            <span>No node matches “{find}”.</span>
          ) : (
            matches.slice(0, 8).map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => onSearch({ model: n.id })}
                className="rounded-sm border border-border px-2 py-0.5 font-mono text-xs hover:bg-hover"
              >
                {n.id}
              </button>
            ))
          )}
        </div>
      ) : null}

      <div className="flex items-stretch gap-4">
        <div className="relative h-[720px] min-w-0 flex-1 overflow-auto rounded-md border border-border bg-surface [background-image:radial-gradient(var(--color-border)_1px,transparent_1px)] [background-size:20px_20px]">
          <div
            style={{
              width: graph.width * zoom,
              height: graph.height * zoom,
              minHeight: 480,
            }}
          >
            <div
              className="relative origin-top-left"
              style={{ width: graph.width, height: graph.height, transform: `scale(${zoom})` }}
            >
              <svg
                width={graph.width}
                height={graph.height}
                className="absolute top-0 left-0"
                aria-hidden
              >
                <title>Lineage edges</title>
                {graph.edges.map((e) => {
                  const hot = selected !== null && (e.from === selected || e.to === selected);
                  const dim = keep !== null && !(keep.has(e.from) && keep.has(e.to));
                  return (
                    <path
                      key={`${e.from}→${e.to}`}
                      d={e.d}
                      fill="none"
                      strokeWidth={hot ? 2 : 1.5}
                      className={
                        hot
                          ? "stroke-accent"
                          : dim
                            ? "stroke-border-subtle"
                            : "stroke-border-strong"
                      }
                    />
                  );
                })}
              </svg>
              {graph.columns.map((col) => (
                <span
                  key={`${col.label}-${col.x}`}
                  className="absolute top-3.5 text-xs font-medium tracking-wide text-fg-subtle uppercase"
                  style={{ left: col.x, width: NODE_W }}
                >
                  {col.label} · {col.count}
                </span>
              ))}
              {graph.nodes.map((n) => (
                <div key={n.id} className="absolute" style={{ left: n.x, top: n.y }}>
                  <LineageNode
                    name={n.id}
                    meta={metaOf(n)}
                    status={toneFor(n, colour)}
                    tests={colour === "result" ? testsLabel(n) : undefined}
                    testsTone={n.tests.failed ? "err" : n.tests.warned ? "warn" : "ok"}
                    selected={n.id === selected}
                    dimmed={keep !== null && !keep.has(n.id)}
                    onClick={() => onSearch({ model: n.id })}
                    onDoubleClick={() => openModel(n.id)}
                  />
                </div>
              ))}
            </div>
          </div>
          {/* Legend as a floating chip bottom-left; the zoom stack bottom-right (board). */}
          <div className="pointer-events-none sticky bottom-3 left-3 inline-flex w-fit items-center gap-3 rounded-md border border-border bg-surface/95 px-3 py-1.5 text-sm text-fg-muted shadow-card">
            {legends[colour].map((l) => (
              <span key={l.label} className="flex items-center gap-1.5">
                <StatusDot status={l.tone} hollow={l.hollow} /> {l.label}
              </span>
            ))}
          </div>
          <div className="pointer-events-auto sticky right-3 bottom-3 float-right flex flex-col overflow-hidden rounded-md border border-border bg-surface shadow-card">
            <button
              type="button"
              aria-label="Zoom in"
              className="flex size-7 items-center justify-center border-b border-border-subtle text-fg-muted hover:bg-hover hover:text-fg"
              onClick={() => setZoom((z) => Math.min(1.5, Math.round((z + 0.1) * 10) / 10))}
            >
              +
            </button>
            <button
              type="button"
              aria-label="Zoom out"
              className="flex size-7 items-center justify-center text-fg-muted hover:bg-hover hover:text-fg"
              onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.1) * 10) / 10))}
            >
              −
            </button>
          </div>
        </div>

        <SelectionPanel
          workspace={workspace}
          project={project}
          env={env}
          envName={envName}
          threads={detail.environments.find((e) => e.slug === env)?.threads ?? null}
          model={selected}
          nodeCount={data.nodes.length}
          canEdit={canEdit}
          onPick={(id) => onSearch({ model: id })}
        />
      </div>
    </>
  );
}

/**
 * The side panel. It asks for the same `GET models/:model` payload the Model detail header
 * uses — one fact, one owner — so a selection here and the full screen can never disagree.
 */
function SelectionPanel({
  workspace,
  project,
  env,
  envName,
  threads,
  model,
  nodeCount,
  canEdit,
  onPick,
}: {
  workspace: string;
  project: string;
  env: string;
  envName: string;
  threads: number | null;
  model: string | null;
  nodeCount: number;
  canEdit: boolean;
  onPick: (id: string) => void;
}) {
  const { data, isLoading } = useQuery(modelDetailQuery(workspace, project, model, env));
  const go = useProjectNav(workspace, project);
  const openModel = useOpenModel(workspace, project);
  const run = useRunModel(workspace, project);

  return (
    <aside className="flex w-[310px] shrink-0 flex-col rounded-md border border-border bg-surface">
      {model === null ? (
        <EmptyState
          title="Nothing selected"
          description={`Click one of the ${nodeCount} nodes to see how it was built, what it feeds and how its tests went.`}
        />
      ) : isLoading || !data ? (
        <div className="flex items-center gap-2 p-4 text-fg-muted">
          <Spinner /> Loading {model}…
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-1.5 border-b border-border-subtle p-4">
            <div className="flex items-center gap-2">
              <StatusDot
                status={data.decision.tone === "neutral" ? "neutral" : data.decision.tone}
              />
              <span className="font-mono text-md font-semibold">{data.id}</span>
              <span className="flex-1" />
              <MetaChip className="h-5 px-2 text-2xs">{data.kind}</MetaChip>
            </div>
            <span className="text-fg-muted">{data.decision.title}</span>
          </div>
          <dl className="flex flex-col">
            {data.facts.map((f) => (
              <div
                key={f.key}
                className="grid grid-cols-[96px_minmax(0,1fr)] gap-2.5 border-b border-border-subtle px-4 py-2"
              >
                <dt className="text-fg-subtle">{f.key}</dt>
                <dd className={`truncate text-sm ${f.mono ? "font-mono" : ""}`}>{f.value}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-col gap-2 p-4">
            <span className="text-xs font-medium tracking-wide text-fg-subtle uppercase">
              Neighbours
            </span>
            {data.neighbours.length === 0 ? (
              <span className="text-sm text-fg-subtle">None · this node stands alone.</span>
            ) : (
              data.neighbours.map((n) => (
                <button
                  key={`${n.direction}-${n.id}`}
                  type="button"
                  onClick={() => onPick(n.id)}
                  className="flex items-center gap-2 text-left"
                >
                  <span className="w-[70px] shrink-0 text-xs text-fg-subtle">{n.direction}</span>
                  <StatusDot status={dotOf[n.status]} className="size-1.5" />
                  <span className="font-mono text-sm text-accent hover:underline">{n.id}</span>
                </button>
              ))
            )}
          </div>
          <span className="flex-1" />
          <div className="flex flex-col gap-2 border-t border-border-subtle p-4">
            <Button variant="primary" onClick={() => openModel(data.id)}>
              Open model
            </Button>
            <div className="grid grid-cols-2 gap-2">
              {canEdit ? (
                <Button
                  variant="secondary"
                  loading={run.isPending}
                  onClick={() =>
                    run.mutate(
                      { model: data.id, selector: `+${data.id}+`, env },
                      {
                        onSuccess: (r) => {
                          if (r.run) {
                            toast.success(
                              `Queued #${r.run.number} · dbt build --select +${data.id}+`,
                            );
                            go(`runs/${r.run.id}`);
                          }
                        },
                        onError: (e) =>
                          toast.error(e instanceof Error ? e.message : "Could not queue the run"),
                      },
                    )
                  }
                >
                  <Play className="size-3" aria-hidden />
                  <span className="font-mono text-sm">+{data.id}+</span>
                </Button>
              ) : null}
              <Button variant="secondary" onClick={() => openModel(data.id, "sql")}>
                Compiled SQL
              </Button>
            </div>
            {canEdit ? (
              <span className="text-center text-xs text-fg-subtle">
                Run uses the {envName} environment{threads ? ` · ${threads} threads` : ""}
              </span>
            ) : null}
          </div>
        </>
      )}
    </aside>
  );
}

/** Serialises the laid-out graph to a standalone SVG and downloads it. */
function exportSvg(graph: Layout, colour: LineageColour) {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const fill: Record<Status, string> = {
    ok: "#1c8746",
    warn: "#9b6e0e",
    err: "#bb4b3c",
    neutral: "#a5a299",
    running: "#2b64a8",
  };
  const edges = graph.edges
    .map((e) => `<path d="${e.d}" fill="none" stroke="#c9c6bd" stroke-width="1.5"/>`)
    .join("");
  const nodes = graph.nodes
    .map(
      (n) =>
        `<g transform="translate(${n.x},${n.y})"><rect width="${NODE_W}" height="${NODE_H}" rx="10" fill="#ffffff" stroke="#dedcd5"/>` +
        `<circle cx="14" cy="${NODE_H / 2}" r="4" fill="${fill[toneFor(n, colour)]}"/>` +
        `<text x="26" y="${NODE_H / 2 - 4}" font-family="JetBrains Mono, monospace" font-size="12" fill="#201f1d">${esc(n.id)}</text>` +
        `<text x="26" y="${NODE_H / 2 + 12}" font-family="Instrument Sans, sans-serif" font-size="11" fill="#6d6a61">${esc(metaOf(n))}</text></g>`,
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${graph.width}" height="${graph.height}" viewBox="0 0 ${graph.width} ${graph.height}"><rect width="100%" height="100%" fill="#fbfaf7"/>${edges}${nodes}</svg>`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  a.download = "lineage.svg";
  a.click();
  URL.revokeObjectURL(a.href);
}
