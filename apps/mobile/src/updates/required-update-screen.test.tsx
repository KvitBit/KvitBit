import { describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { ReactElement } from "react";
import { allText, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { RequiredUpdateScreen } from "./required-update-screen";

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

describe("RequiredUpdateScreen", () => {
  test("offers update and a direct download without a dismiss action", () => {
    const onAccept = mock(() => undefined);
    const onFallback = mock(() => undefined);
    const tree = hostTree(
      <RequiredUpdateScreen onAccept={onAccept} onFallback={onFallback} />,
      within,
    );
    expect(allText(tree)).toContain("Update Kvitbit to continue.");
    expect(allText(tree)).toContain("Update");
    expect(allText(tree)).toContain("Download in browser");
    const buttons = findAll<{ onPress: () => void }>(tree, "Pressable");
    expect(buttons).toHaveLength(2);
    buttons[0]?.props.onPress();
    buttons[1]?.props.onPress();
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  test("announces progress and hides actions while downloading", () => {
    const tree = hostTree(
      <RequiredUpdateScreen
        activity={{ kind: "downloading", fraction: 0.75 }}
        onAccept={() => undefined}
        onFallback={() => undefined}
      />,
      within,
    );
    expect(allText(tree)).toContain("Downloading update…");
    expect(findAll(tree, "Pressable")).toHaveLength(0);
    const progress = Arr.findFirst(
      findAll<{ accessibilityValue?: unknown }>(tree, "View"),
      (node) => node.props.accessibilityValue !== undefined,
    );
    expect(Option.getOrUndefined(progress)?.props.accessibilityValue).toEqual({
      min: 0,
      max: 100,
      now: 75,
    });
  });

  test("shows preparation status while the update is working", () => {
    const tree = hostTree(
      <RequiredUpdateScreen activity={{ kind: "working" }} onAccept={() => undefined} />,
      within,
    );
    expect(allText(tree)).toContain("Preparing update…");
    expect(findAll(tree, "Pressable")).toHaveLength(0);
  });

  test.each([
    ["permission", "Allow Kvitbit to install apps in Android settings.", "Open settings"],
    ["error", "The update failed. Try again.", "Try again"],
  ] as const)("shows %s status and the available action", (kind, message, action) => {
    const onAccept = mock(() => undefined);
    const tree = hostTree(<RequiredUpdateScreen activity={{ kind }} onAccept={onAccept} />, within);
    expect(allText(tree)).toContain(message);
    const buttons = findAll<{ onPress: () => void }>(tree, "Pressable");
    expect(allText(tree)).toContain(action);
    expect(buttons).toHaveLength(1);
    buttons[0]?.props.onPress();
    expect(onAccept).toHaveBeenCalledTimes(1);
  });
});
