import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import {
  API_KEY_PREFIX,
  CARDDAV_ALLOW,
  CARDDAV_BODY_MAX_BYTES,
  CARDDAV_DAV_HEADER,
  CARDDAV_FAILURES,
  CARDDAV_METHODS,
  CARDDAV_PRINCIPAL_PATH,
  CARDDAV_REPORTS,
  CARDDAV_REQUIRED_SCOPE,
  CARDDAV_ROOT,
  CARDDAV_VCARD_VERSION,
  CARDDAV_WELL_KNOWN_PATH,
  CARDDAV_WWW_AUTHENTICATE,
  carddavBookPath,
  carddavCardPath,
  DOC_PAGES,
  type DocBlock,
  docPageMarkdown,
  pageSections,
  RATE_LIMITS,
  READ_SCOPES,
  rateLimitText,
} from "../../src";

const page = DOC_PAGES.carddav;
const markdown = docPageMarkdown({ origin: "https://kvitbit.example" })(page);

/** The rows of the first table in the section titled `title`. */
const tableIn = (title: string): ReadonlyArray<ReadonlyArray<string>> => {
  const found = Arr.findFirst(pageSections(page), (section) => section.title === title);
  if (found._tag === "None") return [];
  const table = Arr.findFirst(
    found.value.blocks,
    (block): block is Extract<DocBlock, { _tag: "Table" }> => block._tag === "Table",
  );
  return table._tag === "Some" ? table.value.rows : [];
};
const column = (rows: ReadonlyArray<ReadonlyArray<string>>, index: number) =>
  Arr.map(rows, (row) => row[index]);

describe("/docs/carddav matches the CardDAV contract", () => {
  test("the methods table lists exactly the served methods, in order", () => {
    expect(column(tableIn("Supported methods"), 0)).toEqual(
      Arr.map(CARDDAV_METHODS, (method) => `\`${method}\``),
    );
    expect(markdown).toContain(`DAV: ${CARDDAV_DAV_HEADER}`);
    expect(markdown).toContain(`Allow: ${CARDDAV_ALLOW}`);
    for (const report of CARDDAV_REPORTS) expect(markdown).toContain(`\`${report}\``);
  });

  test("the status table lists every documented refusal status, in order", () => {
    const rows = tableIn("Limits and status codes");
    expect(column(rows, 0)).toEqual(Arr.map(Rec.values(CARDDAV_FAILURES), String));
    for (const row of rows) expect(row[1]).not.toBe("");
  });

  test("the paths table derives from the contract builders", () => {
    expect(column(tableIn("Server address"), 1)).toEqual([
      `\`${CARDDAV_ROOT}\``,
      `\`${CARDDAV_PRINCIPAL_PATH}\``,
      `\`${carddavBookPath("<workspace id>")}\``,
      `\`${carddavCardPath("<workspace id>", "<contact id>")}\``,
    ]);
    expect(markdown).toContain(`\`${CARDDAV_WELL_KNOWN_PATH}\``);
  });

  test("auth, limits and format quote the contract values", () => {
    expect(READ_SCOPES).toContain(CARDDAV_REQUIRED_SCOPE);
    expect(markdown).toContain(`\`${CARDDAV_REQUIRED_SCOPE}\` scope`);
    expect(markdown).toContain(`\`${API_KEY_PREFIX}<key id>_<secret>\``);
    expect(markdown).toContain(CARDDAV_WWW_AUTHENTICATE);
    expect(markdown).toContain(`at most ${CARDDAV_BODY_MAX_BYTES / 1024} KiB`);
    expect(markdown).toContain(
      `${rateLimitText(RATE_LIMITS.dav)} per ${RATE_LIMITS.dav.per}, answered with ${RATE_LIMITS.dav.status}`,
    );
    expect(markdown).toContain(`vCard ${CARDDAV_VCARD_VERSION}`);
  });
});
