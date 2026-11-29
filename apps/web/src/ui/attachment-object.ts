import { Html } from "@effect/ui/html";
import { type Action, type Children, frag } from "@kvitbit/effect-ui-jsx/runtime";
import type { Markup } from "./html";

// Effect UI's intrinsic vocabulary omits the object tag used for PDF previews.
export const AttachmentObject = <R = never>({
  url,
  contentType,
  children,
}: {
  readonly url: string;
  readonly contentType: string;
  readonly children?: Children<R>;
}): Markup<R> =>
  new Html.Element<Action>("object")
    .attr("data", url)
    .attr("type", contentType)
    .children(frag(children));
