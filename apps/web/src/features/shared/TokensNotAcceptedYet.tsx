/** Under both token lists: tokens can be created and revoked, but no route authenticates with one. */
export function TokensNotAcceptedYet() {
  return (
    <p className="border-t border-border-subtle px-4 py-3 text-xs text-fg-muted">
      The API does not accept these tokens yet: it answers only to a signed-in browser session.
      Tokens created here are saved for when it does.
    </p>
  );
}
