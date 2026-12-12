import type { FieldIssue } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Str from "effect/String";
import type { RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ContactFormErrorCode,
  type ContactFormState,
  type ContactRecord,
  contactFormFromRecord,
  emptyContactForm,
} from "./model";

/**
 * Opens a Contact created or refreshed by `contacts.fromIco` with what the user typed before the
 * lookup: registry particulars win, typed emails, roles, phone and note stay until Save.
 */
export const registryDraftForm: {
  (record: ContactRecord): (typed: ContactFormState) => ContactFormState;
  (typed: ContactFormState, record: ContactRecord): ContactFormState;
} = Fn.dual(2, (typed: ContactFormState, record: ContactRecord): ContactFormState => {
  const fromRecord = contactFormFromRecord(record);
  const keep = (value: string, fallback: string) => (Str.trim(value) === "" ? fallback : value);
  return {
    ...fromRecord,
    roles: Arr.dedupe([...fromRecord.roles, ...typed.roles]),
    billingEmails: Arr.dedupe([...fromRecord.billingEmails, ...typed.billingEmails]),
    phone: keep(typed.phone, fromRecord.phone),
    note: keep(typed.note, fromRecord.note),
  };
});

// Hands the merged draft across the replace navigation from the new-contact route; one use.
const pendingRegistryDrafts = new Map<string, ContactFormState>();

export const stashRegistryDraft = (form: ContactFormState & { readonly id: string }): void => {
  const { id, ...draft } = form;
  pendingRegistryDrafts.set(id, draft);
};

/** The stashed draft for `record`, only while it still matches the loaded revision. */
export const takeRegistryDraft = (record: ContactRecord): ContactFormState | null => {
  const pending = pendingRegistryDrafts.get(record.id);
  pendingRegistryDrafts.delete(record.id);
  return pending?.editingRevision === record.revision ? pending : null;
};

export function useContactDraft({
  initialMode,
  loadedRecord,
  savingRef,
  invalidateLookup,
  clearLookupNotice,
}: {
  readonly initialMode: "view" | "edit";
  readonly loadedRecord: ContactRecord | null;
  readonly savingRef: RefObject<boolean>;
  readonly invalidateLookup: () => void;
  readonly clearLookupNotice: () => void;
}) {
  const [mode, setMode] = useState<"view" | "edit">(initialMode);
  const [form, setForm] = useState<ContactFormState>(emptyContactForm);
  const [clientErrors, setClientErrors] = useState<
    Readonly<Partial<Record<string, ContactFormErrorCode>>>
  >({});
  const [serverIssues, setServerIssues] = useState<ReadonlyArray<FieldIssue>>([]);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [staleRevision, setStaleRevision] = useState<boolean>(false);
  const [duplicateIco, setDuplicateIco] = useState<boolean>(false);
  const restoredRegistryDraft = useHydrateContactForm(loadedRecord, form, setForm);

  const handleChangeForm = useCallback(
    (updater: (prev: ContactFormState) => ContactFormState) => {
      if (savingRef.current) return;
      invalidateLookup();
      setForm(updater);
      setClientErrors({});
      setServerIssues([]);
      setDuplicateIco(false);
    },
    [invalidateLookup, savingRef],
  );

  const edit = (record: ContactRecord) => {
    if (savingRef.current) return;
    setForm(contactFormFromRecord(record));
    setMode("edit");
  };

  const cancel = (record: ContactRecord) => {
    if (savingRef.current) return;
    invalidateLookup();
    clearLookupNotice();
    setForm(contactFormFromRecord(record));
    setClientErrors({});
    setServerIssues([]);
    setBannerError(null);
    setStaleRevision(false);
    setMode("view");
  };

  const reloadLatest = (record: ContactRecord) => {
    invalidateLookup();
    clearLookupNotice();
    setForm(contactFormFromRecord(record));
    setClientErrors({});
    setServerIssues([]);
    setDuplicateIco(false);
    setStaleRevision(false);
    setBannerError(null);
  };

  return {
    mode,
    setMode,
    form,
    setForm,
    clientErrors,
    setClientErrors,
    serverIssues,
    setServerIssues,
    bannerError,
    setBannerError,
    staleRevision,
    setStaleRevision,
    duplicateIco,
    setDuplicateIco,
    restoredRegistryDraft,
    handleChangeForm,
    edit,
    cancel,
    reloadLatest,
  };
}

function useHydrateContactForm(
  loadedRecord: ContactRecord | null,
  form: ContactFormState,
  setForm: (updater: (current: ContactFormState) => ContactFormState) => void,
): number {
  const [restoredCount, setRestoredCount] = useState<number>(0);
  const revisionRef = useRef(form.editingRevision);
  revisionRef.current = form.editingRevision;
  useEffect(() => {
    if (loadedRecord === null || revisionRef.current !== null) return;
    const stashed = takeRegistryDraft(loadedRecord);
    if (stashed !== null) {
      revisionRef.current = stashed.editingRevision;
      setForm(() => stashed);
      setRestoredCount((count) => count + 1);
      return;
    }
    const next = contactFormFromRecord(loadedRecord);
    revisionRef.current = next.editingRevision;
    setForm(() => next);
  }, [loadedRecord, setForm]);
  return restoredCount;
}
