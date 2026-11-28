import { transformEtsx } from "@kvitbit/effect-ui-jsx";
import { plugin } from "bun";

const etsxFile = /\.etsx$/;

plugin({
  name: "effect-ui-jsx",
  setup(build) {
    build.onLoad({ filter: etsxFile }, ({ path }) =>
      Bun.file(path)
        .text()
        .then((source) => {
          const result = transformEtsx(source, { fileName: path });
          const diagnostic = result.diagnostics?.[0];
          if (diagnostic !== undefined) throw new SyntaxError(`${path}: ${diagnostic.messageText}`);
          return { contents: result.text, loader: "ts" };
        }),
    );
  },
});
