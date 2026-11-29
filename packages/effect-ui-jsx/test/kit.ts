// @effect-diagnostics missingPipeableSignature:off
import { type Action, type Children, tag } from "@kvitbit/effect-ui-jsx/runtime";

export const DemoHeading = (_props: Readonly<Record<string, never>>) =>
  tag("h1", null, "Effect UI + TS 7.1 Content Mapper");

export const Card = <R = never>(props: {
  readonly title: string;
  readonly children?: Children<R>;
}) => tag("section", { "aria-label": props.title }, props.children);

export const Badge = (props: { readonly label: string; readonly tone?: "neutral" | "strong" }) =>
  tag("span", { "data-tone": props.tone ?? "neutral" }, props.label);

export const LabeledButton = (props: { readonly label: string; readonly onClick: Action }) =>
  tag("button", { type: "button", onClick: props.onClick }, props.label);
