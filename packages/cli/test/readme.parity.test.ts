import { expect, test } from "bun:test";
import { cliReadme } from "../scripts/readmeText";
import { files } from "./harness";

test("README.md is the text readme:generate writes from the CLI spec", async () => {
  const committed = await files.read(`${import.meta.dirname}/../README.md`);
  expect(committed).toBe(cliReadme());
});
