import { expect, test } from "bun:test";
import { transformEtsx } from "../transform.mjs";

test("keeps explicit type arguments on component elements", () => {
  const { text, diagnostics } = transformEtsx("const x = <Table<Row> rows={rows} />;", {
    fileName: "table.etsx",
  });
  expect(diagnostics).toBeUndefined();
  expect(text).toContain("__effectUiComp(Table<Row>, ");
});
