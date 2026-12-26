import { expect, test } from "bun:test";
import { createRequire } from "node:module";

test("the SVG selector overrides support nested elements and class selectors", () => {
  // Resolve the installed chain because a mismatched domutils can break css-select at runtime.
  const svg = createRequire(import.meta.resolve("react-native-svg"));
  const selector = createRequire(svg.resolve("css-select"));
  const { Element } = selector("domhandler");
  const { selectOne, selectAll } = svg("css-select");
  const path = new Element("path", { class: "active" });
  const root = new Element("svg", {}, [path]);
  path.parent = root;

  expect(selectOne("svg > path.active", [root])).toBe(path);
  expect(selectAll("svg:has(path)", [root])).toEqual([root]);
});
