import { BrowserHost } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { BootstrapJson } from "../app/root";

const decodeBootstrap = Schema.decodeUnknownOption(BootstrapJson(Schema.JsonObject));

/** The SSR `#kb-state` payload, or `None` when the page has none or it fails to decode. */
export const readBootstrap = (document: ParentNode) =>
  decodeBootstrap(document.querySelector("#kb-state")?.textContent);

// BrowserHost.mount appends to `container`. Server HTML that could not be hydrated
// must go first, or the page shows a second `div.kb-root` beside it.
// @effect-diagnostics-next-line missingPipeableSignature:off -- Drop-in for BrowserHost.mount, which has no pipeable form.
export const mountFresh: typeof BrowserHost.mount = (component, props, container, options) =>
  Layer.unwrap(
    Effect.sync(() => {
      container.replaceChildren();
      return BrowserHost.mount(component, props, container, options);
    }),
  );
