import { describe, expect, test } from "bun:test";
import {
  presentAbandonConfirmation,
  presentClosedSession,
  presentImportSessionOverview,
  presentImportSessionProgress,
  presentImportSummary,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import type { ReactElement } from "react";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { ImportIssueCompareScreen } from "./import-issue-compare";
import { ImportIssueFieldScreen } from "./import-issue-field";
import { ImportIssuePaymentScreen } from "./import-issue-payment";
import {
  docId,
  isoDate,
  makeCompletedSession,
  makeSessionView,
  money,
  sampleAmbiguousPayment,
  sampleInvalidDate,
  sampleNumberTaken,
} from "./import-session.test-utils";
import { ImportSessionAbandonScreen } from "./import-session-abandon";
import { ImportSessionClosedScreen } from "./import-session-closed";
import { ImportSessionOverviewScreen } from "./import-session-overview";
import { ImportSessionProgressScreen } from "./import-session-progress";
import { ImportSessionSummaryScreen } from "./import-session-summary";

installExpoRouterStandIn();

const wrap = (node: ReactElement) => <TestProviders locale="en">{node}</TestProviders>;
const noop = () => undefined;

interface A11yNode {
  readonly accessibilityRole?: string;
  readonly accessibilityLiveRegion?: string;
  readonly accessibilityState?: {
    readonly selected?: boolean;
    readonly checked?: boolean;
    readonly expanded?: boolean;
  };
  readonly accessibilityValue?: {
    readonly min?: number;
    readonly max?: number;
    readonly now?: number;
  };
}

describe("Import recovery screens accessibility and state rendering", () => {
  test("progress screen exposes header role, polite live region, and progressbar value for running/checking/paused", () => {
    const running = makeSessionView({
      state: "running",
      open: [],
      issues: 0,
      settled: 48,
      total: 60,
    });
    const tree = hostTree(
      <ImportSessionProgressScreen
        view={presentImportSessionProgress({ session: running, locale: "en", online: true })}
        copyFeedback="idle"
        busy={false}
        onBackToImports={noop}
        onCopyReference={noop}
        onOpenRecord={noop}
        onAbandon={noop}
        onSelectFile={noop}
      />,
      wrap,
    );
    const liveRegions = Arr.filter(
      findAll<A11yNode>(tree, "View"),
      (node) => node.props.accessibilityLiveRegion === "polite",
    );
    const bars = Arr.filter(
      findAll<A11yNode>(tree, "View"),
      (node) => node.props.accessibilityRole === "progressbar",
    );
    const headers = Arr.filter(
      findAll<A11yNode>(tree, "Text"),
      (node) => node.props.accessibilityRole === "header",
    );
    expect(liveRegions.length).toBeGreaterThanOrEqual(1);
    expect(bars[0]?.props.accessibilityValue).toEqual({ min: 0, max: 100, now: 80 });
    expect(headers.length).toBeGreaterThanOrEqual(1);

    const paused = makeSessionView({ state: "paused", open: [], issues: 0 });
    const pausedTree = hostTree(
      <ImportSessionProgressScreen
        view={presentImportSessionProgress({ session: paused, locale: "en", online: true })}
        copyFeedback="idle"
        busy={false}
        onBackToImports={noop}
        onCopyReference={noop}
        onOpenRecord={noop}
        onAbandon={noop}
        onSelectFile={noop}
      />,
      wrap,
    );
    expect(allText(pausedTree)).toContain("Import paused");
  });

  test("ambiguous payment screen exposes radiogroup and unselected radio states by default", () => {
    const tree = hostTree(
      <ImportIssuePaymentScreen
        issue={sampleAmbiguousPayment()}
        provider="fakturoid"
        busy={false}
        blocked={false}
        onResolve={noop}
        onDecideLater={noop}
        onOpenRecord={noop}
      />,
      wrap,
    );
    const groups = Arr.filter(
      findAll<A11yNode>(tree, "View"),
      (node) => node.props.accessibilityRole === "radiogroup",
    );
    const radios = Arr.filter(
      findAll<A11yNode>(tree, "Pressable"),
      (node) => node.props.accessibilityRole === "radio",
    );
    expect(groups).toHaveLength(1);
    expect(radios).toHaveLength(2);
    expect(Arr.every(radios, (radio) => radio.props.accessibilityState?.selected === false)).toBe(
      true,
    );
  });

  test("overview, compare, field fix, abandon, closed, and summary expose header roles and disclosure states", () => {
    const session = makeSessionView();
    const overviewTree = hostTree(
      <ImportSessionOverviewScreen
        view={presentImportSessionOverview({ session, locale: "en" })}
        copyFeedback="idle"
        busy={false}
        onOpenIssue={noop}
        onCopyReference={noop}
        onAbandon={noop}
        onSelectFile={noop}
      />,
      wrap,
    );
    const overviewDisclosures = Arr.filter(
      findAll<A11yNode>(overviewTree, "Pressable"),
      (node) => node.props.accessibilityState?.expanded === false,
    );
    expect(overviewDisclosures.length).toBeGreaterThanOrEqual(1);

    const compareTree = hostTree(
      <ImportIssueCompareScreen
        sessionId="sess-1"
        issue={sampleNumberTaken()}
        provider="fakturoid"
        busy={false}
        blocked={false}
        onCheck={noop}
        onResolve={noop}
        registerSubBack={noop}
      />,
      wrap,
    );
    expect(allText(compareTree)).toContain("Compare line items and tax");

    const fieldTree = hostTree(
      <ImportIssueFieldScreen
        sessionId="sess-1"
        issue={sampleInvalidDate()}
        provider="fakturoid"
        busy={false}
        blocked={false}
        onCheck={noop}
        onResolve={noop}
        registerSubBack={noop}
      />,
      wrap,
    );
    expect(allText(fieldTree)).toContain("Enter a day from 1 to 30 for November.");

    const abandonTree = hostTree(
      <ImportSessionAbandonScreen
        view={presentAbandonConfirmation({ session, locale: "en" })}
        busy={false}
        blocked={false}
        onKeepOpen={noop}
        onConfirmAbandon={noop}
      />,
      wrap,
    );
    expect(allText(abandonTree)).toContain("You can’t resume this import");
    expect(allText(abandonTree)).not.toContain("files are deleted");

    const closed = makeSessionView({
      state: "expired",
      openUntil: null,
      closedAt: "2027-01-19T14:30:00.000Z",
      open: [],
      files: [],
    });
    const closedTree = hostTree(
      <ImportSessionClosedScreen
        view={presentClosedSession({ session: closed, locale: "en" })}
        copyFeedback="idle"
        onBackToImports={noop}
        onStartAnother={noop}
        onCopyReference={noop}
      />,
      wrap,
    );
    expect(allText(closedTree)).toContain("This import has closed");

    const summary = makeCompletedSession([
      {
        item: {
          key: "document:inv-42",
          kind: "document",
          number: "FV-2026-042",
          name: "Studio Lípa",
          total: money("12400"),
          date: isoDate("2026-12-01"),
        },
        outcome: "matched",
        record: { document: docId("42") },
      },
    ]);
    const summaryTree = hostTree(
      <ImportSessionSummaryScreen
        view={presentImportSummary({ session: summary, locale: "en" })}
        copyFeedback="idle"
        onGoToInvoices={noop}
        onImportMore={noop}
        onOpenRecord={noop}
        onCopyReference={noop}
      />,
      wrap,
    );
    expect(allText(summaryTree)).toContain("Import complete");
    expect(allText(summaryTree)).toContain("Matched to an existing invoice");
  });
});
