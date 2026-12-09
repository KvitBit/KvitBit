import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as React from "react";
import { allText, find, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { Button } from "./button";
import { TextField, type TextFieldProps } from "./field";

interface Host {
  readonly className?: string;
  readonly testID?: string;
  readonly accessibilityLiveRegion?: string;
  readonly children?: React.ReactNode;
}

const within = (node: React.ReactElement) => <TestProviders>{node}</TestProviders>;

const hostChildren = (node: React.ReactNode): ReadonlyArray<React.ReactElement<Host>> =>
  React.isValidElement<Host>(node)
    ? Arr.filter(React.Children.toArray(node.props.children), (child) =>
        React.isValidElement<Host>(child),
      )
    : [];

/** The host children of the field's outer View: label, control, message. */
const slots = (props: Partial<TextFieldProps>) =>
  hostChildren(
    hostTree(
      <TextField label="Company ID" value="" onChangeText={() => undefined} {...props} />,
      within,
    ),
  );

const lookup = <Button testID="lookup" label="Look up" onPress={() => undefined} />;

describe("TextField", () => {
  test("without an action the input box sits directly under the label", () => {
    const [label, box, ...rest] = slots({});
    expect(label?.type).toBe("Text");
    expect(box?.type).toBe("View");
    expect(box?.props.className).not.toContain("flex-wrap");
    expect(box?.props.className).not.toContain("basis-40");
    expect(find(box, "TextInput")).toBeDefined();
    expect(rest).toHaveLength(0);
  });

  test("an action shares a wrapping row with the input box", () => {
    const [, row, ...rest] = slots({ action: lookup });
    expect(row?.props.className).toContain("flex-row flex-wrap items-stretch gap-2");
    const [box, action, ...extra] = hostChildren(row);
    // A non-zero basis lets the row wrap the action under the box on narrow screens.
    expect(box?.props.className).toContain("basis-40");
    expect(box?.props.className).toContain("grow");
    expect(box?.props.className).toContain("shrink");
    const [input] = hostChildren(box);
    expect(input?.type).toBe("TextInput");
    expect(input?.props.className).toContain("min-w-0");
    expect(action?.props.testID).toBe("lookup");
    expect(extra).toHaveLength(0);
    expect(rest).toHaveLength(0);
  });

  test("trailing stays inside the box when an action is present", () => {
    const [, row] = slots({
      trailing: <Button testID="clear" kind="text" label="Clear" onPress={() => undefined} />,
      action: lookup,
    });
    const [box, action] = hostChildren(row);
    expect(allText(box)).toContain("Clear");
    expect(action?.props.testID).toBe("lookup");
  });

  test("an error renders below the control row, outside it", () => {
    const [, row, message] = slots({ action: lookup, error: "Enter 8 digits" });
    expect(allText(row)).toContain("Look up");
    expect(allText(row)).not.toContain("Enter 8 digits");
    expect(message?.type).toBe("Text");
    expect(allText(message)).toBe("Enter 8 digits");
    expect(message?.props.accessibilityLiveRegion).toBe("polite");
  });

  test("a hint renders below the control row until an error replaces it", () => {
    const [, row, hint] = slots({ action: lookup, supporting: "8 digits" });
    expect(allText(row)).not.toContain("8 digits");
    expect(allText(hint)).toBe("8 digits");

    const [, , message, ...rest] = slots({
      action: lookup,
      supporting: "8 digits",
      error: "Enter 8 digits",
    });
    expect(allText(message)).toBe("Enter 8 digits");
    expect(rest).toHaveLength(0);
  });

  test("a label action sits beside the label, above the control", () => {
    const [labelRow, box] = slots({
      labelAction: <Button testID="paste" kind="text" label="Paste" onPress={() => undefined} />,
    });
    expect(labelRow?.props.className).toContain("justify-between");
    expect(allText(labelRow)).toContain("Company ID");
    expect(allText(labelRow)).toContain("Paste");
    expect(find(box, "TextInput")).toBeDefined();
  });

  test("null or false action does not render a wrap row", () => {
    for (const action of [null, false] as const) {
      const [label, box] = slots({ action });
      expect(label?.type).toBe("Text");
      expect(box?.props.className).not.toContain("flex-wrap");
      expect(find(box, "TextInput")).toBeDefined();
    }
  });
});
