import { type DocPage, p } from "../model";

// Owned by the cli-spec stream; it replaces this stub with the derived guide.
export const cliDoc: DocPage = {
  id: "cli",
  path: "/docs/cli",
  mirror: "/docs/cli.md",
  navTitle: "CLI",
  title: "Kvitbit CLI",
  description:
    "Install the kvitbit command from npm or Homebrew and manage contacts, documents, and expenses from the terminal, with JSON output and structured exit codes.",
  blocks: [p("The kvitbit command calls the Kvitbit REST API with a workspace API key.")],
};
