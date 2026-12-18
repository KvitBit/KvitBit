import { MoneyMath } from "@kvitbit/domain/contract";
import { formatMoney } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import { displayAmount } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import BookOpen from "lucide-react-native/icons/book-open";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, Card, Section, SegmentedChoice, Text, TextField } from "../../ui";
import type { EditorCalculation } from "./editor-calculation";
import {
  type EditorDraft,
  type EditorLineDraft,
  type EditorValidation,
  VAT_TREATMENTS,
} from "./editor-model";
import type { EditorLineActions } from "./editor-state";

interface LineControls {
  readonly isLocked: boolean;
  readonly showVat: boolean;
  readonly pricesIncludeVat: EditorDraft["pricesIncludeVat"];
  readonly canPickPrice: boolean;
  readonly pickPrice: (key: string) => void;
  readonly canRemoveLine: boolean;
  readonly removeLine: EditorLineActions["removeLine"];
  readonly updateLine: EditorLineActions["updateLine"];
  readonly currency: EditorDraft["currency"];
}

export function EditorLinesSection({
  lines,
  preview,
  validation,
  addLine,
  controls,
}: {
  readonly lines: ReadonlyArray<EditorLineDraft>;
  readonly preview: EditorCalculation["preview"];
  readonly validation: EditorValidation | null;
  readonly addLine: EditorLineActions["addLine"];
  readonly controls: LineControls;
}) {
  const { t } = useI18n();
  const { isLocked } = controls;
  return (
    <Section
      title={t("documents.editor.section.lines")}
      action={
        !isLocked ? (
          <Button
            kind="tonal"
            icon={Plus}
            label={t("documents.editor.line.add")}
            testID="editor-add-line"
            onPress={addLine}
          />
        ) : null
      }
    >
      {Arr.map(lines, (line, index) => (
        <EditorLine
          key={line.key}
          line={line}
          index={index}
          controls={controls}
          lineCalc={preview?.lines[index]}
          lineError={validation?.lines[line.key]}
        />
      ))}
    </Section>
  );
}

type LineCalculation = NonNullable<EditorCalculation["preview"]>["lines"][number];

function EditorLine({
  line,
  index,
  controls,
  lineCalc,
  lineError,
}: {
  readonly line: EditorLineDraft;
  readonly index: number;
  readonly controls: LineControls;
  readonly lineCalc: LineCalculation | undefined;
  readonly lineError: string | undefined;
}) {
  const { t } = useI18n();
  const { currency, isLocked, updateLine } = controls;
  return (
    <Card>
      <EditorLineHeader controls={controls} lineKey={line.key} index={index} />
      <TextField
        label={t("documents.editor.line.description")}
        value={line.description}
        onChangeText={(value) => updateLine(line.key, { description: value })}
        disabled={isLocked}
        testID={`editor-line-desc-${index}`}
      />

      <View className="flex-row gap-2">
        <View className="flex-1">
          <TextField
            label={t("documents.editor.line.quantity")}
            value={line.quantity}
            onChangeText={(value) => updateLine(line.key, { quantity: value })}
            keyboardType="decimal-pad"
            disabled={isLocked}
            testID={`editor-line-qty-${index}`}
          />
        </View>
        <View className="flex-1">
          <TextField
            label={t("documents.editor.line.unit")}
            value={line.unit}
            onChangeText={(value) => updateLine(line.key, { unit: value })}
            disabled={isLocked}
          />
        </View>
        <View className="flex-1">
          <TextField
            label={t("documents.editor.line.unitPrice")}
            value={line.unitPrice}
            onChangeText={(value) => updateLine(line.key, { unitPrice: value })}
            keyboardType="decimal-pad"
            disabled={isLocked}
            testID={`editor-line-price-${index}`}
          />
        </View>
      </View>

      <EditorLineVat controls={controls} line={line} />
      {lineCalc !== undefined && (
        <EditorLineTotal
          lineCalc={lineCalc}
          showVat={controls.showVat}
          pricesIncludeVat={controls.pricesIncludeVat}
          currency={currency}
        />
      )}

      {lineError !== undefined && (
        <Text variant="bodySmall" color="error">
          {lineError}
        </Text>
      )}
    </Card>
  );
}

function EditorLineTotal({
  lineCalc,
  showVat,
  pricesIncludeVat,
  currency,
}: {
  readonly lineCalc: LineCalculation;
  readonly showVat: boolean;
  readonly pricesIncludeVat: EditorDraft["pricesIncludeVat"];
  readonly currency: EditorDraft["currency"];
}) {
  const { t, locale } = useI18n();
  const inclVat = showVat && pricesIncludeVat === true;
  let label = t("documents.editor.line.total");
  if (showVat) {
    label = inclVat
      ? t("documents.editor.line.totalInclVat")
      : t("documents.editor.line.totalExclVat");
  }
  const amount = displayAmount(inclVat ? lineCalc.gross : lineCalc.net);
  return (
    <Text variant="meta" color="onSurfaceVariant" numeric>
      {`${label}: ${formatMoney(locale, MoneyMath.make(amount, currency))}`}
    </Text>
  );
}

function EditorLineHeader({
  controls,
  lineKey,
  index,
}: {
  readonly controls: LineControls;
  readonly lineKey: string;
  readonly index: number;
}) {
  const { t } = useI18n();
  const { canPickPrice, canRemoveLine, pickPrice, removeLine } = controls;
  return (
    <View className="flex-row items-center justify-between">
      <Text variant="labelMedium" color="onSurfaceVariant">
        {`#${index + 1}`}
      </Text>
      <View className="flex-row items-center gap-1">
        {canPickPrice && (
          <Button
            kind="text"
            icon={BookOpen}
            label={t("documents.editor.line.fromPriceList")}
            testID={`editor-line-pricelist-${index}`}
            onPress={() => pickPrice(lineKey)}
          />
        )}
        {canRemoveLine && (
          <Button
            kind="text"
            icon={Trash2}
            label={t("documents.editor.line.remove")}
            testID={`editor-line-remove-${index}`}
            onPress={() => removeLine(lineKey)}
          />
        )}
      </View>
    </View>
  );
}

function EditorLineVat({
  controls,
  line,
}: {
  readonly controls: LineControls;
  readonly line: EditorLineDraft;
}) {
  const { t } = useI18n();
  const { isLocked, showVat, updateLine } = controls;
  if (!showVat) return null;
  return (
    <SegmentedChoice
      label={t("documents.editor.line.vat")}
      value={line.treatment}
      choices={Arr.map(VAT_TREATMENTS, (tr) => ({
        value: tr,
        label: t(enumKey({ name: "vatTreatment", value: tr })),
      }))}
      onChange={(value) => {
        if (!isLocked) updateLine(line.key, { treatment: value });
      }}
    />
  );
}
