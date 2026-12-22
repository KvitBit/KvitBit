import type { Intent, RecordSyncState } from "@kvitbit/ui-port/local";
import { recordSyncState } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import * as React from "react";

interface LayoutProps {
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly testID?: string;
}

// Opacity (a disabled button) changes no geometry; every other class might.
const layoutClasses = (className: string | undefined): string =>
  Arr.join(
    Arr.filter(Str.split(className ?? "", " "), (token) => !Str.startsWith("opacity-")(token)),
    " ",
  );

/**
 * The in-flow layout of a host tree: element types, classes and test ids. Children of a reserved
 * slot (`isSlot`) are left out, since only they may change with transport state (ADR-0018 L1).
 */
export const layoutSignature = ({
  node,
  isSlot,
}: {
  readonly node: React.ReactNode;
  readonly isSlot: (testID: string) => boolean;
}): string => {
  if (Predicate.isString(node) || Predicate.isNumber(node)) return "#";
  if (Arr.isArray(node)) {
    return Arr.join(
      Arr.map(React.Children.toArray(node), (child) => layoutSignature({ node: child, isSlot })),
      "",
    );
  }
  if (!React.isValidElement<LayoutProps>(node)) return "";
  const { className, testID, children } = node.props;
  const type = Predicate.isString(node.type) ? node.type : "?";
  const head = `<${type} ${layoutClasses(className)} ${testID ?? ""}>`;
  if (testID !== undefined && isSlot(testID)) return `${head}</slot>`;
  return `${head}${layoutSignature({ node: children, isSlot })}</>`;
};

/**
 * Transport scenarios from ADR-0018's layout matrix, as the intent state and `awaited` lease each
 * leaves a pending edit in: idle has none; offline queues outside the lease; online sends at any
 * latency stay awaited; past the 10 s lease the send continues in the background.
 */
export const TRANSPORT_SCENARIOS: ReadonlyArray<{
  readonly label: string;
  readonly state: Intent["state"] | null;
  readonly awaited: boolean;
}> = [
  { label: "idle", state: null, awaited: false },
  { label: "offline", state: { _tag: "Queued" }, awaited: false },
  { label: "50ms", state: { _tag: "InFlight", since: 0 }, awaited: true },
  { label: "700ms", state: { _tag: "InFlight", since: 0 }, awaited: true },
  { label: "3s", state: { _tag: "InFlight", since: 0 }, awaited: true },
  { label: ">10s", state: { _tag: "InFlight", since: 0 }, awaited: false },
];

/** The row sync state the real presentation projection gives `intent` in each scenario. */
export const scenarioSyncState = ({
  intent,
  scenario,
}: {
  readonly intent: Intent;
  readonly scenario: (typeof TRANSPORT_SCENARIOS)[number];
}): RecordSyncState =>
  scenario.state === null
    ? "synced"
    : recordSyncState(
        [{ ...intent, state: scenario.state }],
        scenario.awaited ? new Set([intent.id]) : new Set<string>(),
      );
