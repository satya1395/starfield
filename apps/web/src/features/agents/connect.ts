import { type AgentClient, MCP_PATH } from "@starfield/contracts";

/** The MCP server's address on the console's own origin. */
export const mcpUrl = () => `${window.location.origin}${MCP_PATH}`;

export const claudeCommand = (token: string) =>
  `claude mcp add --transport http starfield ${mcpUrl()} --header "Authorization: Bearer ${token}"`;

/** What to paste for each client, with the token in it. Shown once, right after connecting. */
export function connectInstructions(client: AgentClient, token: string) {
  switch (client) {
    case "claude_code":
      return {
        label: "Run this in your terminal",
        code: claudeCommand(token),
        copy: "Copy command",
        ask: "Start Claude Code and ask: “Which of our metrics can I trust today?”",
      };
    case "cursor":
      return {
        label: "Add this to .cursor/mcp.json",
        code: JSON.stringify(
          {
            mcpServers: {
              starfield: { url: mcpUrl(), headers: { Authorization: `Bearer ${token}` } },
            },
          },
          null,
          2,
        ),
        copy: "Copy JSON",
        ask: "Open Cursor’s chat and ask: “Which of our metrics can I trust today?”",
      };
    case "other":
      return {
        label: "Point your MCP client at this server with this header",
        code: `URL: ${mcpUrl()}\nTransport: Streamable HTTP\nAuthorization: Bearer ${token}`,
        copy: "Copy",
        ask: "Have your agent call list_metrics.",
      };
  }
}

export const CLIENT_LABEL: Record<AgentClient, string> = {
  claude_code: "Claude Code",
  cursor: "Cursor",
  other: "Another MCP client",
};
