import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { html } from "lit";
import { waitFor } from "storybook/test";
import { fixtureJSON, type ApiFixture } from "../stories/api-fixture.js";
import "./chiso-knowledge-bases.js";

const lenses = [
  {
    id: "project-handbook",
    name: "Handbook",
    purpose: "How we work and what to keep in mind.",
  },
  {
    id: "reference",
    name: "Reference",
    purpose: "Precise definitions, contracts and examples.",
  },
  {
    id: "code-map",
    name: "Code map",
    purpose: "Components, entry points and code links.",
  },
  {
    id: "decisions-tradeoffs",
    name: "Decisions",
    purpose: "Choices, alternatives and tradeoffs.",
  },
  {
    id: "howtos-runbooks",
    name: "Runbooks",
    purpose: "Steps to follow and how to verify them.",
  },
  {
    id: "lessons-postmortems",
    name: "Lessons learned",
    purpose: "What worked and what to improve.",
  },
  {
    id: "research-evidence",
    name: "Research",
    purpose: "Claims, evidence and open questions.",
  },
  {
    id: "product-insights",
    name: "Customer insights",
    purpose: "User needs supported by observations.",
  },
];
const bases = [
  {
    id: "flask",
    name: "Flask",
    kind: "github",
    location: "pallets/flask",
    ref: "main",
    folder: "docs",
    lens: lenses[2],
    version: 1,
    contentRevision: 1,
  },
  {
    id: "interviews",
    name: "Customer interviews",
    kind: "local",
    location: "/projects/customer-interviews",
    lens: lenses[7],
    version: 1,
    contentRevision: 1,
  },
  {
    id: "support",
    name: "Support playbook",
    kind: "url",
    location: "https://example.org/runbooks",
    lens: lenses[4],
    version: 1,
    contentRevision: 1,
  },
];
const fixture: ApiFixture = ({ url }) =>
  url.pathname.endsWith("knowledge-bases")
    ? fixtureJSON(url.searchParams.has("lenses") ? { lenses } : bases)
    : fixtureJSON({
        enabled: true,
        provider: "default",
        intervalHours: 24,
        runs: [],
      });
const meta = {
  title: "Screens/Memory/Project knowledge bases",
  parameters: { layout: "fullscreen", apiFixture: fixture },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Table: Story = {
  render: () =>
    html`<chiso-knowledge-bases projectId="demo"></chiso-knowledge-bases>`,
};
async function menu(canvas: HTMLElement) {
  const view = canvas.querySelector("chiso-knowledge-bases")!;
  await waitFor(() => {
    if (view.shadowRoot?.querySelector("#add-kb")?.hasAttribute("disabled"))
      throw Error("Loading knowledge bases");
  });
  view.shadowRoot!.querySelector<HTMLElement>("#add-kb")!.click();
  await view.updateComplete;
  return view;
}
export const SourceMenu: Story = {
  ...Table,
  play: async ({ canvasElement }) => {
    await menu(canvasElement);
  },
};
export const AddDirectory: Story = {
  ...Table,
  play: async ({ canvasElement }) => {
    const view = await menu(canvasElement);
    view.shadowRoot!.querySelector<HTMLElement>("chiso-ui-menu-item")!.click();
  },
};
export const EditRepository: Story = {
  ...Table,
  play: async ({ canvasElement }) => {
    const view = canvasElement.querySelector("chiso-knowledge-bases")!;
    await waitFor(() => {
      const edit = view.shadowRoot?.querySelector<HTMLElement>(".name");
      if (!edit) throw Error("Loading");
      edit.click();
    });
  },
};
