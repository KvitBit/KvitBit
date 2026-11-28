import { issuesAt } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import { Users } from "lucide-react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Card, ListRow, Section, SwitchRow, Text, TextField } from "../../ui";
import type { ContactOption } from "./codecs";
import type { EditorValidation } from "./editor-model";
import type { EditorControls, EditorDraftFields } from "./editor-state";

const contactSubtitle = (contact: ContactOption): string => {
  const numbers: string[] = [];
  if ((contact.ico ?? "") !== "") numbers.push(`IČO ${contact.ico}`);
  if ((contact.dic ?? "") !== "") numbers.push(`DIČ ${contact.dic}`);
  return numbers.length > 0 ? Arr.join(numbers, " · ") : Arr.join(contact.billingEmails, ", ");
};

export function EditorPartiesSection({
  draft,
  setDraft,
  isLocked,
  isIssued,
  selectedContact,
  openPicker,
  validation,
  serverIssues,
}: EditorDraftFields & {
  readonly isIssued: boolean;
  readonly selectedContact: ContactOption | null;
  readonly openPicker: () => void;
  readonly validation: EditorValidation | null;
  readonly serverIssues: EditorControls["serverIssues"];
}) {
  const { t, text: resolveText } = useI18n();
  return (
    <Section title={t("documents.editor.section.parties")}>
      <Card>
        <ListRow
          title={selectedContact?.name ?? t("documents.editor.contact")}
          subtitle={
            selectedContact === null
              ? t("documents.editor.contactSearch")
              : contactSubtitle(selectedContact)
          }
          leading={Users}
          testID="editor-contact-picker"
          {...(isLocked ? {} : { onPress: openPicker })}
        />
        {validation?.contact !== undefined ? (
          <Text variant="bodySmall" color="error">
            {validation.contact}
          </Text>
        ) : null}
        {Arr.map(issuesAt(serverIssues, ["contact"]), (iss) => (
          <Text
            key={`${Arr.join(Arr.map(iss.path, String), ".")}-${iss.text.key}`}
            variant="bodySmall"
            color="error"
          >
            {resolveText(iss.text)}
          </Text>
        ))}
        {isIssued && !isLocked ? (
          <SwitchRow
            label={t("documents.editor.refreshParties")}
            value={draft.refreshParties}
            onChange={(value) => setDraft({ ...draft, refreshParties: value })}
          />
        ) : null}
      </Card>
    </Section>
  );
}

function dateError(error: string | undefined) {
  return error === undefined ? {} : { error };
}

export function EditorDatesSection({
  draft,
  setDraft,
  isLocked,
  showTaxableSupplyDate,
  validation,
}: EditorDraftFields & {
  readonly showTaxableSupplyDate: boolean;
  readonly validation: EditorValidation | null;
}) {
  const { t } = useI18n();
  return (
    <Section title={t("documents.editor.section.dates")}>
      <Card>
        <TextField
          label={t("documents.editor.issueDate")}
          value={draft.issuedOn}
          onChangeText={(value) => setDraft({ ...draft, issuedOn: value })}
          placeholder="YYYY-MM-DD"
          disabled={isLocked}
          {...dateError(validation?.issuedOn)}
          testID="editor-issued-on"
        />
        {showTaxableSupplyDate ? (
          <TextField
            label={t("documents.editor.taxableSupplyDate")}
            value={draft.taxableSupplyOn}
            onChangeText={(value) => setDraft({ ...draft, taxableSupplyOn: value })}
            placeholder="YYYY-MM-DD"
            disabled={isLocked}
            {...dateError(validation?.taxableSupplyOn)}
            testID="editor-taxable-supply-on"
          />
        ) : null}
        <TextField
          label={t("documents.editor.dueDate")}
          value={draft.dueOn}
          onChangeText={(value) => setDraft({ ...draft, dueOn: value })}
          placeholder="YYYY-MM-DD"
          disabled={isLocked}
          {...dateError(validation?.dueOn)}
          testID="editor-due-on"
        />
      </Card>
    </Section>
  );
}

export function EditorNotesSection({ draft, setDraft, isLocked }: EditorDraftFields) {
  const { t } = useI18n();
  return (
    <Section title={t("documents.editor.section.notes")}>
      <Card>
        <TextField
          label={t("documents.editor.note")}
          testID="editor-note"
          value={draft.note}
          onChangeText={(value) => setDraft({ ...draft, note: value })}
          multiline
          disabled={isLocked}
        />
      </Card>
    </Section>
  );
}
