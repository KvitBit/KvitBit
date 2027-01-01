import type { ImportSessionView } from "@kvitbit/api-contract";
import {
  type AmbiguousPaymentIssue,
  formatSessionText,
  type ImportSessionOverviewView,
  importProviderLabel,
  importSessionCopy,
  presentAmbiguousPayment,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, Text } from "../../ui";
import { DividerBlock, ImportSessionDetailsSection } from "./import-session-parts";
import type { CopyFeedback } from "./use-import";

/** Screen 01: Issue list and progress overview. */
export function ImportSessionOverviewScreen({
  view,
  copyFeedback,
  busy,
  onOpenIssue,
  onCopyReference,
  onAbandon,
  onSelectFile,
}: {
  readonly view: ImportSessionOverviewView;
  readonly copyFeedback: CopyFeedback;
  readonly busy: boolean;
  readonly onOpenIssue: (issueId: string) => void;
  readonly onCopyReference: (reference: string) => void;
  readonly onAbandon: () => void;
  readonly onSelectFile: (fileId: string) => void;
}) {
  return (
    <View className="gap-4">
      <View className="gap-1">
        <Text variant="bodySmall" color="onSurfaceVariant" numeric>
          {view.metaLine}
        </Text>
        <Text variant="headlineSmall" accessibilityRole="header">
          {view.heading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
          {view.summaryLine}
        </Text>
      </View>

      {Arr.map(view.issues, (issue) => (
        <View
          key={issue.id}
          testID={`import-issue-row-${issue.id}`}
          className="gap-3 border-t border-outline-variant py-4"
        >
          <View className="gap-1">
            <Text variant="titleMedium" accessibilityRole="header">
              {issue.title}
            </Text>
            <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
              {issue.subtitle}
            </Text>
            {issue.detail !== null && (
              <Text variant="bodySmall" color="onSurfaceVariant">
                {issue.detail}
              </Text>
            )}
          </View>
          <Button
            kind={issue.actionEmphasis === "primary" ? "filled" : "outlined"}
            label={issue.actionLabel}
            disabled={busy}
            onPress={() => onOpenIssue(issue.id)}
          />
        </View>
      ))}

      {view.expiryLine !== null && (
        <View className="border-t border-outline-variant pt-4">
          <Text variant="bodySmall" color="onSurfaceVariant" numeric>
            {view.expiryLine}
          </Text>
        </View>
      )}

      <ImportSessionDetailsSection
        details={view.details}
        copyFeedback={copyFeedback}
        onCopyReference={onCopyReference}
        onAbandon={view.details.canAbandon ? onAbandon : undefined}
        onSelectFile={onSelectFile}
        disabled={busy}
      />
    </View>
  );
}

/** Screen 07-match: Single ambiguous payment focus right after a save check finds a match. */
export function ImportPaymentFocusScreen({
  session,
  issue,
  overview,
  copyFeedback,
  busy,
  onCompare,
  onDecideLater,
  onCopyReference,
  onAbandon,
  onSelectFile,
}: {
  readonly session: ImportSessionView;
  readonly issue: AmbiguousPaymentIssue;
  readonly overview: ImportSessionOverviewView;
  readonly copyFeedback: CopyFeedback;
  readonly busy: boolean;
  readonly onCompare: () => void;
  readonly onDecideLater: () => void;
  readonly onCopyReference: (reference: string) => void;
  readonly onAbandon: () => void;
  readonly onSelectFile: (fileId: string) => void;
}) {
  const { locale } = useI18n();
  const catalog = importSessionCopy(locale);
  const paymentView = presentAmbiguousPayment({ issue, provider: session.provider, locale });
  const focus = paymentView.focusSummary;
  const providerName = importProviderLabel({ provider: session.provider, locale });
  const complete = formatSessionText({
    locale,
    template: catalog.progressComplete,
    params: { settled: session.settled, total: session.total },
  });

  return (
    <View className="gap-4">
      <View className="gap-1">
        <Text variant="headlineSmall" accessibilityRole="header">
          {focus.heading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
          {`${complete} · ${providerName}`}
        </Text>
      </View>

      <DividerBlock>
        <Text variant="titleMedium" numeric>
          {focus.itemHeading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
          {focus.itemSubtitle}
        </Text>
      </DividerBlock>

      {focus.matchHeading !== null && focus.matchBody !== null && (
        <DividerBlock>
          <Text variant="titleMedium">{focus.matchHeading}</Text>
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {focus.matchBody}
          </Text>
        </DividerBlock>
      )}

      <DividerBlock>
        <Text variant="titleMedium" accessibilityRole="header">
          {focus.promptHeading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {focus.promptBody}
        </Text>
        <View className="gap-2 pt-2">
          <Button label={focus.compareLabel} disabled={busy} onPress={onCompare} />
          <Button kind="text" label={focus.laterLabel} disabled={busy} onPress={onDecideLater} />
        </View>
      </DividerBlock>

      <ImportSessionDetailsSection
        details={overview.details}
        copyFeedback={copyFeedback}
        onCopyReference={onCopyReference}
        onAbandon={overview.details.canAbandon ? onAbandon : undefined}
        onSelectFile={onSelectFile}
        disabled={busy}
      />
    </View>
  );
}
