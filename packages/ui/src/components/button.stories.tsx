import type { Meta, StoryObj } from "@storybook/react-vite";
import { Play } from "lucide-react";
import { Button } from "./button";
import { RunButton } from "./run-button";

const meta = {
  title: "Primitives/Button",
  component: Button,
  args: { children: "Run now" },
} satisfies Meta<typeof Button>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Primary: Story = { args: { variant: "primary" } };
export const Secondary: Story = { args: { variant: "secondary" } };
export const Ghost: Story = { args: { variant: "ghost" } };
export const Danger: Story = { args: { variant: "danger", children: "Delete project…" } };
export const Loading: Story = { args: { variant: "primary", loading: true, children: "Running…" } };
export const WithIcon: Story = {
  args: { variant: "primary" },
  render: (args) => (
    <Button {...args}>
      <Play className="size-3.5" aria-hidden /> Run now
    </Button>
  ),
};
export const Sizes: Story = {
  render: () => (
    <div className="flex items-center gap-2">
      <Button size="sm">Logs</Button>
      <Button size="md">Filter</Button>
      <Button size="lg">Run now</Button>
    </div>
  ),
};

export const RunActions: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <RunButton intent="run" variant="primary" />
      <RunButton intent="again" />
      <RunButton intent="from-failure" variant="primary" />
      <RunButton intent="failed-tests" />
      <RunButton intent="once" variant="primary" size="sm" />
      <RunButton intent="run" size="sm" iconless />
    </div>
  ),
};
