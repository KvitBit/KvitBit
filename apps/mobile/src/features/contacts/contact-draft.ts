import type { FieldIssue } from "@kvitbit/ui-port/api";
import type { RefObject } from "react";
import { useCallback, useEffect, useState } from "react";
import {
  type ContactFormErrorCode,
  type ContactFormState,
  type ContactRecord,
  contactFormFromRecord,
  emptyContactForm,
} from "./model";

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

  // Keep a draft and its base revision until the user explicitly reloads it.
  useEffect(() => {
    if (loadedRecord === null) return;
    setForm((current) =>
      current.editingRevision === null ? contactFormFromRecord(loadedRecord) : current,
    );
  }, [loadedRecord]);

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

  const reloadLatest = (reload: () => void) => {
    if (savingRef.current) return;
    invalidateLookup();
    clearLookupNotice();
    setForm((current) => ({ ...current, editingRevision: null }));
    setStaleRevision(false);
    setBannerError(null);
    reload();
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
    handleChangeForm,
    edit,
    cancel,
    reloadLatest,
  };
}
