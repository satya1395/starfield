/** Under the workspace token list: no route authenticates with a workspace token yet. */
export function TokensNotAcceptedYet() {
  return (
    <p className="border-t border-border-subtle px-4 py-3 text-xs text-fg-muted">
      The API does not accept workspace tokens yet. To connect an agent to a project's metrics,
      create a project token with the metrics:read scope in that project's Settings, Tokens.
    </p>
  );
}
