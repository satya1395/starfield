import { METRIC_PANEL_GRAINS } from "@starfield/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import type { MetricSqlChoice } from "@/features/metrics/MetricSqlSection";
import { type MetricsFilter, MetricsPage } from "@/features/metrics/MetricsPage";
import { metricsQuery } from "@/lib/api/queries";
import { DEFAULT_ENV, projectSearch } from "@/lib/search";

const search = projectSearch.extend({
  status: z.enum(["all", "healthy", "tests", "old_data", "broken"]).optional(),
  q: z.string().optional(),
  /** The metric whose panel is open. */
  metric: z.string().optional(),
  /** Its SQL: one row per month and no split when not set. */
  grain: z.enum(METRIC_PANEL_GRAINS).optional().catch(undefined),
  split: z.string().optional(),
});

export const Route = createFileRoute("/w/$workspace/p/$project/metrics")({
  validateSearch: search,
  loaderDeps: ({ search: s }) => ({ env: s.env ?? DEFAULT_ENV }),
  loader: ({ context, params, deps }) =>
    context.queryClient.ensureQueryData(metricsQuery(params.workspace, params.project, deps.env)),
  component: () => {
    const { workspace, project } = Route.useParams();
    const s = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <MetricsPage
        workspace={workspace}
        project={project}
        env={s.env ?? DEFAULT_ENV}
        status={s.status ?? "all"}
        q={s.q ?? ""}
        metric={s.metric || null}
        sql={{ grain: s.grain ?? "month", split: s.split || null }}
        onSearch={(
          patch: {
            status?: MetricsFilter;
            q?: string;
            metric?: string | null;
          } & Partial<MetricSqlChoice>,
        ) =>
          navigate({
            search: (prev) => {
              const status = patch.status ?? prev.status;
              const metric = "metric" in patch ? patch.metric : prev.metric;
              // Another metric has other columns, so its SQL starts from the defaults.
              const kept = metric === prev.metric ? prev : {};
              const grain = patch.grain ?? kept.grain;
              const split = "split" in patch ? patch.split : kept.split;
              return {
                env: prev.env,
                status: status === "all" ? undefined : status,
                q: (patch.q ?? prev.q) || undefined,
                metric: metric || undefined,
                grain: grain === "month" ? undefined : grain,
                split: split || undefined,
              };
            },
            replace: true,
          })
        }
      />
    );
  },
});
