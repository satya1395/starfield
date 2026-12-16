import { connections } from "@starfield/fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useQueueConnectionTest } from "./queries";

describe("connection changes", () => {
  it("refresh every list of connections, the paged table included", async () => {
    const client = new QueryClient();
    const lists = ["connections", "connections-page", "connection-picks"].map((l) => [
      l,
      "acme-data",
    ]);
    for (const key of lists) client.setQueryData(key, []);
    const { result } = renderHook(() => useQueueConnectionTest("acme-data"), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    act(() => result.current.mutate(connections[0]?.id ?? ""));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    for (const key of lists) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
