import { type DocPage, p } from "../model";

// Owned by the carddav-webmcp stream; it replaces this stub with the derived guide.
export const webmcpDoc: DocPage = {
  id: "webmcp",
  path: "/docs/webmcp",
  mirror: "/docs/webmcp.md",
  navTitle: "WebMCP",
  title: "Kvitbit WebMCP tools",
  description:
    "Browser tools that agents call in a Kvitbit tab: public site tools and workspace tools after sign-in.",
  blocks: [p("Supported browsers expose Kvitbit tools to agents through WebMCP.")],
};
