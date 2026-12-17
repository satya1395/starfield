import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { AgentsPage } from "@/features/agents/AgentsPage";
import { agentsQuery } from "@/lib/api/queries";
import { projectSearch } from "@/lib/search";

const search = projectSearch.extend({
  /** The agent whose panel is open (its token id). */
  agent: z.string().optional(),
  /** The connect drawer is open. The token it shows is never in the URL. */
  connect: z.boolean().optional(),
});

export const Route = createFileRoute("/w/$workspace/p/$project/agents")({
  validateSearch: search,
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(agentsQuery(params.workspace, params.project)),
  component: () => {
    const { workspace, project } = Route.useParams();
    const s = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <AgentsPage
        workspace={workspace}
        project={project}
        agent={s.agent ?? null}
        connect={s.connect ?? false}
        onSearch={(patch) =>
          navigate({
            search: (prev) => {
              const agent = "agent" in patch ? patch.agent : prev.agent;
              const connect = "connect" in patch ? patch.connect : prev.connect;
              return { env: prev.env, agent: agent || undefined, connect: connect || undefined };
            },
            replace: true,
          })
        }
      />
    );
  },
});
