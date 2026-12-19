import config from "../../../../knip.config.ts";

export default {
  entry: ["test/fixtures/knip/entry.ts"],
  project: ["test/fixtures/knip/**/*.{ts,etsx}"],
  compilers: config.compilers,
};
