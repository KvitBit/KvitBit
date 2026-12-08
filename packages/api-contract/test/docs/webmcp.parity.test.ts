import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import {
  DOC_PAGES,
  type DocBlock,
  pageSections,
  WEBMCP_SITE_PAGES,
  WEBMCP_TOOLS,
  type WebMcpVisibility,
  webMcpTools,
} from "../../src";

const page = DOC_PAGES.webmcp;

const sectionTable = (title: string) => {
  const section = Arr.findFirst(pageSections(page), (candidate) => candidate.title === title);
  if (section._tag === "None") throw new Error(`Missing section ${title}`);
  const tables = Arr.filter(
    section.value.blocks,
    (block): block is Extract<DocBlock, { _tag: "Table" }> => block._tag === "Table",
  );
  const [table] = tables;
  if (table === undefined) throw new Error(`Missing table in ${title}`);
  return table.rows;
};

const toolsOf = (visibility: WebMcpVisibility) =>
  Arr.filter(webMcpTools, (tool) => tool.visibility === visibility);

test.each([
  ["Public tools", "public"],
  ["Workspace tools", "workspace"],
] as const)("%s table lists the %s descriptors in order with their text", (title, visibility) => {
  expect(Arr.map(sectionTable(title), (row) => [row[0], row[1], row[3]])).toEqual(
    Arr.map(toolsOf(visibility), (tool) => [
      `\`${tool.name}\``,
      tool.description,
      tool.readOnly ? "Yes" : "No",
    ]),
  );
});

test("only kvitbit_navigate leaves its input to the web app", () => {
  expect(
    Arr.map(
      Arr.filter(webMcpTools, (tool) => tool.input === undefined),
      (tool) => tool.name,
    ),
  ).toEqual([WEBMCP_TOOLS.kvitbit_navigate.name]);
});

test("navigation targets table lists every site page the navigate tool accepts", () => {
  expect(sectionTable("Navigation targets")).toEqual(
    Arr.map(WEBMCP_SITE_PAGES, (sitePage) => [sitePage.title, `\`${sitePage.path}\``]),
  );
});

test("the comparison counts every descriptor", () => {
  const tools = Arr.findFirst(sectionTable("WebMCP and Remote MCP"), (row) => row[0] === "Tools");
  expect(tools._tag === "Some" ? tools.value[1] : undefined).toBe(
    `${webMcpTools.length} browser tools`,
  );
});
