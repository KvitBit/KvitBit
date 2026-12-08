import { type DocPage, p } from "../model";

// Owned by the webhooks-contract stream; it replaces this stub with the derived guide.
export const webhooksDoc: DocPage = {
  id: "webhooks",
  path: "/docs/webhooks",
  mirror: "/docs/webhooks.md",
  navTitle: "Webhooks",
  title: "Kvitbit webhooks",
  description:
    "Receive signed workspace events over HTTPS: payload schemas, signature verification, delivery status handling, and retries.",
  blocks: [p("Webhooks send workspace events to your HTTPS endpoint.")],
};
