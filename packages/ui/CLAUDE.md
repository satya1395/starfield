# packages/ui

The design system: tokens, theme, primitives and composites, consumed by `apps/web` as source (not
built). Storybook: `pnpm storybook` (the package's `build` script is `storybook build`).
Map: [docs/code-map/web-app.md](../../docs/code-map/web-app.md#the-ui-kit-and-theming).

- Reuse composites before writing markup: `StatTile`, `Card`, `FactsGrid`, `BarStrip`,
  `TableFooter`, `SplitButton`, `LoadMore`, `Picker` (`src/components/composites.tsx`). Screens that
  hand-roll these drift apart.
- Raw colour values belong only in `src/tokens.css`, which has four blocks: light, dark, warm, warm
  dark. Map a new token in `src/theme.css`, then use it by name.
- Dark mode keys off the `data-theme` attribute on the root, not `prefers-color-scheme`.
- Tailwind sees kit classes only through the `@source` line in `apps/web/src/styles.css`; a class
  in a brand-new kit file can be missed by the dev server until the next edit.
- Toasts are for confirmations only. Messages a person needs to read use the inline
  `Alert`/`useAlert`. A control whose only effect is a toast does not ship.
- Layout or visual changes to a component come with a Storybook story and a screenshot in the pull request.
