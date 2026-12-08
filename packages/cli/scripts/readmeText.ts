/**
 * `packages/cli/README.md` as text: the `/docs/cli` guide rendered from the shared CLI spec,
 * plus notes for contributors. `readme.ts` writes it; `readme.parity.test.ts` compares it.
 */
import { DEVELOPER_DOCS, DOC_PAGES, docBodyMarkdown } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Str from "effect/String";

const ORIGIN = "https://kvitbit.com";
const page = DOC_PAGES.cli;

/** npm and GitHub readers get the HTML guides, not their `.md` mirrors. */
const htmlLinks = (markdown: string) =>
  Arr.reduce(DEVELOPER_DOCS, markdown, (text, doc) =>
    Str.replaceAll(`${ORIGIN}${doc.mirror}`, `${ORIGIN}${doc.path}`)(text),
  );

const development = `## Development

\`\`\`sh
bun run --filter @kvitbit/cli build             # writes dist/cli.mjs
bun test packages/cli
node packages/cli/dist/cli.mjs --help
bun run --filter @kvitbit/cli readme:generate   # rewrites this README
\`\`\`

Command names, help text, settings and exit codes come from \`packages/api-contract/src/cliSpec.ts\`, which also renders [the CLI guide](${ORIGIN}${page.path}) and this README. Change them there, then run \`readme:generate\`. \`bun run --filter @kvitbit/cli test:docs-parity\` fails when the command tree, the exit codes or this README differ from the spec.

The build bundles the private \`@kvitbit/api-contract\` and \`@kvitbit/domain\` packages into \`dist/cli.mjs\`, so the published package has no runtime dependencies. Pushing a \`cli-v<version>\` tag publishes it to npm and updates the Homebrew formula (\`.github/workflows/cli-release.yml\`).`;

export const cliReadme = (): string =>
  `# @kvitbit/cli

<!-- Generated from packages/api-contract/src/docs/pages/cli.ts by \`bun run readme:generate\`. -->

${page.description} The guide is also at ${ORIGIN}${page.path}.

${htmlLinks(docBodyMarkdown({ origin: ORIGIN })(page))}

${development}
`;
