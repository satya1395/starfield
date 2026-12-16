import type { RunDetail, StepLogs } from "@starfield/contracts";
import * as fx from "@starfield/fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { server } from "@/mocks/server";
import { RunDetailPage } from "./RunDetailPage";

/**
 * Run detail tails a live step over server-sent events instead of polling every 700 ms.
 * The poll is still there, and this file is the reason: a browser behind something that will not
 * pass `text/event-stream`, or a stream that dies for good, has to keep showing log lines. So:
 * the stream feeds the viewer when it works, and a stream that errors hands back to the poll.
 */

const RUN = fx.runs[0]?.id ?? "run_4813";
/** The step the fixtures leave mid-flight once the run detail below says the run is running. */
const LIVE_STEP = 5;

type Listener = (e: MessageEvent) => void;

/** Whatever the test installs on `globalThis.EventSource`; jsdom has no implementation. */
class FakeEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static opened: FakeEventSource[] = [];
  readyState = FakeEventSource.OPEN;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Listener[]>();
  constructor(readonly url: string) {
    FakeEventSource.opened.push(this);
  }
  addEventListener(kind: string, fn: Listener) {
    this.listeners.set(kind, [...(this.listeners.get(kind) ?? []), fn]);
  }
  removeEventListener() {}
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  emit(kind: string, data: unknown) {
    for (const fn of this.listeners.get(kind) ?? [])
      fn({ data: JSON.stringify(data) } as MessageEvent);
  }
  /** A stream that is closed for good — a 404, a proxy that refuses the content type. */
  fail() {
    this.readyState = FakeEventSource.CLOSED;
    this.onerror?.();
  }
}

function installEventSource() {
  FakeEventSource.opened = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  return FakeEventSource;
}

/** The fixture run, forced mid-flight so the page treats step 5 as live. */
function runningDetail(): RunDetail {
  const project = fx.projectDetail("acme-data", "acme-analytics");
  const environment =
    project?.environments.find((e) => e.slug === "prod") ?? project?.environments[0];
  if (!environment) throw new Error("the acme-analytics fixture has no environment");
  const detail = fx.runDetail(RUN, environment);
  if (!detail) throw new Error(`the fixture has no ${RUN}`);
  return {
    ...detail,
    run: { ...detail.run, status: "running" },
    steps: detail.steps.map((s) =>
      s.index < LIVE_STEP
        ? { ...s, state: "pass" as const }
        : s.index === LIVE_STEP
          ? { ...s, state: "run" as const }
          : { ...s, state: "pending" as const },
    ),
  };
}

const logsOf = (lines: string[], from = 0): StepLogs => ({
  runId: RUN,
  step: LIVE_STEP,
  from,
  nextSince: from + lines.length,
  entries: lines.map((msg, i) => ({
    n: from + i + 1,
    t: `14:20:0${i % 10}`,
    level: "INFO" as const,
    msg,
  })),
  streaming: true,
});

/** Run detail, its status poll and its log poll; `answer` decides what each poll returns. */
function mockRun(detail: RunDetail, answer: () => StepLogs) {
  const polled: string[] = [];
  server.use(
    http.get("/api/workspaces/:workspace/projects/:project/runs/:runId", () =>
      HttpResponse.json(detail),
    ),
    http.get("/api/workspaces/:workspace/projects/:project/runs/:runId/status", () =>
      HttpResponse.json({
        status: "running",
        progress: null,
        steps: detail.steps.map((s) => ({
          index: s.index,
          state: s.state,
          progress: s.progress,
          sub: s.sub,
        })),
      }),
    ),
    http.get("/api/workspaces/:workspace/projects/:project/runs/:runId/logs", ({ request }) => {
      polled.push(new URL(request.url).search);
      return HttpResponse.json(answer());
    }),
  );
  return polled;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function renderRun(initialRun = RUN) {
  let showRun: (runId: string) => void = () => {};
  function Page() {
    const [runId, setRunId] = useState(initialRun);
    showRun = setRunId;
    return <RunDetailPage workspace="acme-data" project="acme-analytics" runId={runId} />;
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: "/w/$workspace/p/$project/runs/$runId",
    component: Page,
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({
      initialEntries: [`/w/acme-data/p/acme-analytics/runs/${RUN}`],
    }),
  });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { showRun: (runId: string) => act(() => showRun(runId)) };
}

afterEach(() => vi.unstubAllGlobals());

describe("Run detail's live log", () => {
  it("appends the lines the stream pushes", async () => {
    const source = installEventSource();
    mockRun(runningDetail(), () => logsOf([]));
    renderRun();

    await vi.waitFor(() => expect(source.opened.length).toBeGreaterThan(0), { timeout: 5_000 });
    const stream = source.opened[source.opened.length - 1];
    if (!stream) throw new Error("no stream was opened");
    expect(stream.url).toContain(`/runs/${RUN}/logs/stream?step=${LIVE_STEP}`);

    stream.emit("log", logsOf(["compiling 142 models"]));
    expect(await screen.findByText("compiling 142 models")).toBeInTheDocument();
    stream.emit("log", { ...logsOf(["OK created fct_orders"], 1), from: 1 });
    expect(await screen.findByText("OK created fct_orders")).toBeInTheDocument();
  });

  it("falls back to polling when the stream errors", async () => {
    const source = installEventSource();
    let hasLine = false;
    const polled = mockRun(runningDetail(), () => (hasLine ? logsOf(["polled line"]) : logsOf([])));
    renderRun();

    await vi.waitFor(() => expect(source.opened.length).toBeGreaterThan(0), { timeout: 5_000 });
    // While the stream is up the poll is off: two 700 ms intervals go by with no request.
    const before = polled.length;
    await wait(1_600);
    expect(polled.length).toBe(before);

    // The stream dies for good — a proxy that will not pass `text/event-stream`, a dead session.
    hasLine = true;
    const stream = source.opened[source.opened.length - 1];
    if (!stream) throw new Error("no stream was opened");
    stream.fail();

    // The poll takes over and the lines keep coming, with no change on screen.
    expect(
      await screen.findByText("polled line", undefined, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(polled.length).toBeGreaterThan(before);
  }, 20_000);
});

describe("Run detail when the run changes", () => {
  it("shows none of the previous run's lines", async () => {
    const source = installEventSource();
    mockRun(runningDetail(), () => logsOf([]));
    const { showRun } = renderRun();
    await vi.waitFor(() => expect(source.opened.length).toBeGreaterThan(0), { timeout: 5_000 });
    source.opened.at(-1)?.emit("log", logsOf(["a line of the first run"]));
    expect(await screen.findByText("a line of the first run")).toBeInTheDocument();

    showRun("run_4899");
    await vi.waitFor(() => expect(source.opened.at(-1)?.url).toContain("/runs/run_4899/"));
    expect(source.opened.at(-1)?.url).toContain("after=0");
    expect(screen.queryByText("a line of the first run")).not.toBeInTheDocument();
  });

  it("reads an open tab again once the run finishes", async () => {
    const source = installEventSource();
    const live = runningDetail();
    mockRun(live, () => logsOf([]));
    let finished = false;
    const tab = fx.runModels(RUN);
    const row = tab?.rows[0];
    if (!tab || !row) throw new Error("the fixture run has no models");
    server.use(
      http.get("/api/workspaces/:workspace/projects/:project/runs/:runId", () =>
        HttpResponse.json(finished ? { ...live, run: { ...live.run, status: "succeeded" } } : live),
      ),
      http.get("/api/workspaces/:workspace/projects/:project/runs/:runId/models", () =>
        HttpResponse.json({
          ...tab,
          rows: finished
            ? [
                { ...row, name: "first_model" },
                { ...row, name: "last_model" },
              ]
            : [{ ...row, name: "first_model" }],
        }),
      ),
    );
    renderRun();
    await vi.waitFor(() => expect(source.opened.length).toBeGreaterThan(0), { timeout: 5_000 });
    await userEvent.setup({ delay: null }).click(screen.getByRole("tab", { name: /Models/ }));
    expect(await screen.findByText("first_model")).toBeInTheDocument();
    expect(screen.queryByText("last_model")).not.toBeInTheDocument();

    finished = true;
    act(() => source.opened.at(-1)?.emit("done", {}));
    await waitFor(() => expect(screen.getByText("last_model")).toBeInTheDocument());
  });
});
