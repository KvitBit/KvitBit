import { describe, expect, mock, test } from "bun:test";
import { CurrencyCode } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { ReactElement, SetStateAction } from "react";
import { View } from "react-native";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import type { EditorDraft } from "./editor-model";

mock.module("expo-router", () => expoRouterStandIn({}));

const { draftForNew } = await import("./editor-model");
const { EditorPaymentSection } = await import("./editor-payment");

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

const DRAFT: EditorDraft = {
  ...draftForNew({
    kind: "invoice",
    workspaceDefaults: {
      taxRegime: "vat_payer",
      currency: CurrencyCode.make("CZK"),
      language: "cs",
      dueDays: 14,
      paymentMethod: "bank_transfer",
      paymentRounding: "none",
      note: "",
      preferredSeriesByKind: {},
    },
    bankAccounts: [],
    seriesList: [],
  }),
  language: "en",
};

interface Press {
  readonly testID?: string;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
}
const isTrigger = (node: ReactElement<Press>) => node.props.testID === "editor-language";

const renderLanguage = (options: {
  readonly hasSavedTerms: boolean;
  readonly isLocked: boolean;
}) => {
  const drafts: Array<SetStateAction<EditorDraft | null>> = [];
  const tree = hostTree(
    <EditorPaymentSection
      draft={DRAFT}
      setDraft={(next) => drafts.push(next)}
      isLocked={options.isLocked}
      isIssued={false}
      canAdmin={false}
      hasSavedTerms={options.hasSavedTerms}
      showVat={false}
      bankAccounts={[]}
      seriesList={[]}
      fxStatus={{ fxLoading: false, cnbFx: null, fxUnavailable: false, error: undefined }}
    />,
    within,
  );
  const field = Arr.findLast(findAll<Press>(tree, View), (view) =>
    Arr.some(findAll<Press>(view, "Pressable"), isTrigger),
  ).pipe(Option.getOrThrow);
  const rows = findAll<Press>(field, "Pressable");
  const row = (label: string) =>
    Arr.findFirst(rows, (node) => Str.startsWith(label)(allText(node)));
  return { drafts, row, trigger: Arr.findFirst(rows, isTrigger).pipe(Option.getOrThrow) };
};

describe("editor language select", () => {
  test("offers keep saved value for a new document and maps it to a null language", () => {
    const view = renderLanguage({ hasSavedTerms: false, isLocked: false });
    expect(allText(view.trigger)).toBe("English");
    view.row("Polski").pipe(Option.getOrThrow).props.onPress?.();
    view.row("Keep saved value").pipe(Option.getOrThrow).props.onPress?.();
    expect(view.drafts).toEqual([
      { ...DRAFT, language: "pl" },
      { ...DRAFT, language: null },
    ]);
  });

  test("hides keep saved value once the document has saved terms", () => {
    const view = renderLanguage({ hasSavedTerms: true, isLocked: false });
    expect(view.row("Keep saved value")).toEqual(Option.none());
  });

  test("a locked document disables the select and ignores picks", () => {
    const view = renderLanguage({ hasSavedTerms: false, isLocked: true });
    expect(view.trigger.props.disabled).toBe(true);
    view.row("Polski").pipe(Option.getOrThrow).props.onPress?.();
    view.row("Keep saved value").pipe(Option.getOrThrow).props.onPress?.();
    expect(view.drafts).toEqual([]);
  });
});
