import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "@/mocks/server";
import { type TestModal, TestModals } from "./TestModals";

const path = "/api/workspaces/:workspace/projects/:project/tests/:test";

function open(modal: TestModal) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <TestModals workspace="acme-data" project="acme-analytics" modal={modal} onClose={() => {}} />
    </QueryClientProvider>,
  );
}

describe("TestModals", () => {
  it("says why there are no failing rows and offers the query that finds them", async () => {
    server.use(
      http.get(`${path}/rows`, () =>
        HttpResponse.json({
          test: "t",
          query: "select 1 as bad",
          columns: [],
          rows: [],
          total: 7,
          unavailable: "dbt reports only how many.",
        }),
      ),
    );
    open({ kind: "rows", test: "t", total: 7 });
    expect(await screen.findByText("dbt reports only how many.")).toBeInTheDocument();
    expect(screen.getByText("select 1 as bad")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy SQL" })).toBeInTheDocument();
    expect(screen.queryByText(/Showing/)).not.toBeInTheDocument();
  });

  it("does not wait forever for a test starfield has no record of", async () => {
    server.use(http.get(`${path}/sql`, () => new HttpResponse(null, { status: 404 })));
    open({ kind: "sql", test: "t" });
    expect(await screen.findByText(/no record of this test/)).toBeInTheDocument();
  });
});
