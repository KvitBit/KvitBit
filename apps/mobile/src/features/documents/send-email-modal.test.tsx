import { describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { ReactElement } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";

mock.module("expo-router", () => expoRouterStandIn({}));

const { SendEmailModal } = await import("./modals");

const within = (node: ReactElement) => (
  <TestProviders>
    <ApiProvider token="tok" origin="http://127.0.0.1:9">
      {node}
    </ApiProvider>
  </TestProviders>
);

interface PressableProps {
  readonly testID?: string;
  readonly accessibilityRole?: string;
  readonly accessibilityLabel?: string;
}

describe("SendEmailModal language", () => {
  test("lists languages inline, so the dialog holds no nested Modal", () => {
    const tree = hostTree(
      within(
        <SendEmailModal
          visible
          numberLabel="2026-0001"
          defaultRecipients={["billing@example.cz"]}
          defaultLanguage="cs"
          busy={false}
          previewCall={() => () => Effect.never}
          onClose={() => undefined}
          onSubmit={() => undefined}
        />,
      ),
      within,
    );
    expect(findAll(tree, "Modal")).toHaveLength(1);
    const [dismiss] = Arr.filter(
      findAll<PressableProps>(tree, "Pressable"),
      (node) => node.props.testID === "send-email-dismiss",
    );
    expect(dismiss?.props.accessibilityLabel).toBe("Close");
    const language = Arr.filter(
      findAll<PressableProps>(tree, "Pressable"),
      (node) => node.props.accessibilityRole === "combobox",
    );
    expect(Arr.map(language, (node) => node.props.accessibilityLabel)).toEqual(["Email language"]);
    expect(allText(tree)).toContain("Čeština");
  });
});
