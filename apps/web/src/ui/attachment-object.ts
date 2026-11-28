import { Html } from "@effect/ui/html";
import type { Markup } from "./html";

// Effect UI's intrinsic vocabulary omits the object tag used for PDF previews.
// @effect-diagnostics-next-line missingPipeableSignature:off
export const AttachmentObject = <Message, Requirements>(
  _h: Html.H<Message>,
  { url, contentType }: { readonly url: string; readonly contentType: string },
  child: Markup<Message, Requirements>,
): Markup<Message, Requirements> =>
  new Html.Element<Message>("object").attr("data", url).attr("type", contentType).children([child]);
