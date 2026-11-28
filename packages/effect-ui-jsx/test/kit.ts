// @effect-diagnostics missingPipeableSignature:off
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";

export const DemoHeading = <Msg>(h: Html.H<Msg>) =>
  h.h1.children("Effect UI + TS 7.1 Content Mapper");

const card = <Msg, R>(
  h: Html.H<Msg>,
  children: View.Children<Msg, R>,
  title: string,
): View.Content<Msg, R> => h.section.attr("aria-label", title).children(children);

const badge = <Msg>(
  h: Html.H<Msg>,
  label: string,
  tone: "neutral" | "strong" = "neutral",
): View.Content<Msg> => h.span.attr("data-tone", tone).children(label);

// JSX adapters for the web kit's positional children and label arguments.
export const Card = <Msg, R = never>(
  h: Html.H<Msg>,
  props: { readonly title: string },
  ...children: ReadonlyArray<View.Input<Msg, R>>
): View.Content<Msg, R> => card(h, children.flat(), props.title);

export const Badge = <Msg>(
  h: Html.H<Msg>,
  props: { readonly label: string; readonly tone?: "neutral" | "strong" },
): View.Content<Msg> => badge(h, props.label, props.tone);

export const LabeledButton = <Msg>(
  h: Html.H<Msg>,
  props: { readonly label: string; readonly onClick: NoInfer<Msg> },
): View.Content<Msg> =>
  h.button.attr("type", "button").on("click", props.onClick).children(props.label);
