import type { ContactId, WorkspaceSummary } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import { describeError, inWorkspace } from "@kvitbit/ui-port/api";
import { formatDate, normalizeIco, validateIco } from "@kvitbit/ui-port/format";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import type { RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { editorWrite, unwrapWritten, useApi } from "../../runtime/api-runtime";
import {
  acquireRequestKey,
  completeRequestKey,
  isRequestIntentExpired,
  requestIntentFailure,
  requestIntentReconciliationCopy,
  settlesRequestIntent,
} from "../../runtime/request-intent";
import { useSession } from "../../session/session-provider";
import { useOverlay } from "../../ui";
import { requestOwner } from "../request-owner";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
} from "../shared/use-autosave";
import { runFeatureEffect } from "../ui-effect";
import type { useContactDetailData } from "./contact-detail-data";
import { registryDraftForm, stashRegistryDraft, type useContactDraft } from "./contact-draft";
import {
  applyRegistryPreview,
  applyRegistryToForm,
  buildContactInput,
  type ContactFormState,
  type ContactRecord,
  contactFormFromRecord,
  diffContactWithRegistry,
  findActiveContactByIco,
  parseContactView,
  type RegistryPreview,
  validateContactForm,
} from "./model";

type ContactRemote = ReturnType<typeof useContactDetailData>["contactRemote"];
type ContactDraft = ReturnType<typeof useContactDraft>;

interface ContactRequestContext {
  readonly workspace: WorkspaceSummary;
  readonly contactId: ContactId | null;
  readonly editable: boolean;
  readonly reviewing: boolean;
  readonly attempted: RefObject<ContactFormState | null>;
  readonly contactRemote: ContactRemote;
  readonly savingRef: RefObject<boolean>;
  readonly mounted: RefObject<boolean>;
}

interface RequestServices {
  readonly api: ReturnType<typeof useApi>;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly i18n: ReturnType<typeof useI18n>;
}

export function useContactRequestGuards() {
  const savingRef = useRef<boolean>(false);
  const mounted = useRef<boolean>(false);
  const lookupSequence = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      lookupSequence.current += 1;
    };
  }, []);
  return { savingRef, mounted, lookupSequence };
}

export function useRegistryLookup(lookupSequence: RefObject<number>) {
  const [lookingUpAres, setLookingUpAres] = useState<boolean>(false);
  const [aresNotice, setAresNotice] = useState<{
    readonly ico: string;
    readonly tone: "info" | "warning" | "error";
    readonly text: string;
  } | null>(null);
  const invalidateLookup = useCallback(() => {
    lookupSequence.current += 1;
    setLookingUpAres(false);
  }, [lookupSequence]);
  return {
    lookingUpAres,
    aresNotice,
    setAresNotice,
    setLookingUpAres,
    lookupSequence,
    invalidateLookup,
  };
}

type RegistryLookup = ReturnType<typeof useRegistryLookup>;
type RegistryNotice = NonNullable<RegistryLookup["aresNotice"]>;

export function useContactRequests({
  context,
  draft,
  lookup,
}: {
  readonly context: ContactRequestContext;
  readonly draft: ContactDraft;
  readonly lookup: RegistryLookup;
}) {
  const services = { api: useApi(), overlay: useOverlay(), i18n: useI18n() };
  const formRef = useRef(draft.form);
  formRef.current = draft.form;
  const save = useSaveContact(context, draft, lookup.invalidateLookup, services);
  const autosave = useContactAutosave(context, draft, formRef, services);
  const archive = useArchiveContact(context, services);
  const registry = useContactRegistryChanges(context, draft, services);

  return {
    autosave,
    editor: {
      ...save,
      onLookupAres: () =>
        startRegistryLookup(context, draft, formRef, lookup, services, () =>
          autosave.markDirty("discrete"),
        ),
      onOpenContactsSearch: () => openDuplicateContact(context, services, draft.form.ico),
    },
    detail: { ...archive, ...registry },
  };
}

function startRegistryLookup(
  context: ContactRequestContext,
  draft: ContactDraft,
  formRef: { current: ContactFormState },
  lookup: RegistryLookup,
  services: RequestServices,
  onApplied?: () => void,
) {
  return context.contactId === null
    ? createFromIco(context, draft, lookup, services)
    : lookupRegistry(context, draft, formRef, lookup, services, onApplied);
}

/** Validates the typed IČO and starts a lookup; `null` when the editor cannot look up now. */
function beginLookup(
  { editable, savingRef }: ContactRequestContext,
  { form, setClientErrors }: ContactDraft,
  { lookupSequence, setLookingUpAres, setAresNotice }: RegistryLookup,
): { readonly ico: string; readonly sequence: number } | null {
  if (!editable || savingRef.current || Str.toUpperCase(Str.trim(form.country)) !== "CZ") {
    return null;
  }
  const check = validateIco(form.ico);
  if (Result.isFailure(check)) {
    setClientErrors({
      ico: check.failure.code === "ico.checksum" ? "ico_checksum" : "ico_format",
    });
    return null;
  }
  const sequence = ++lookupSequence.current;
  setLookingUpAres(true);
  setAresNotice(null);
  setClientErrors({});
  return { ico: normalizeIco(check.success), sequence };
}

/**
 * New contact: `contacts.fromIco` creates (or refreshes the active holder of) the IČO, then the
 * editor reopens on it with the typed values kept and nothing else saved. A result for an IČO
 * the user has since edited is dropped; the Contact it wrote stays in the address book.
 */
function createFromIco(
  context: ContactRequestContext,
  draft: ContactDraft,
  lookup: RegistryLookup,
  { api, i18n }: RequestServices,
) {
  return runFeatureEffect(
    Effect.gen(function* () {
      const started = beginLookup(context, draft, lookup);
      if (started === null) return;
      const { ico, sequence } = started;
      const role = draft.form.roles[0];
      const res = yield* Effect.promise(() =>
        api.run((client) =>
          client.contacts.fromIco({
            params: inWorkspace(context.workspace.id),
            payload: role === undefined ? { ico } : { ico, role },
          }),
        ),
      );
      if (lookup.lookupSequence.current !== sequence) return;
      lookup.setLookingUpAres(false);
      if (res._tag === "Err") {
        lookup.setAresNotice(registryFailureNotice(ico, res.error, i18n));
        return;
      }
      const record = parseContactView(res.value);
      if (record === null) {
        lookup.setAresNotice(
          registryFailureNotice(ico, { _tag: "Unexpected", status: null, requestId: null }, i18n),
        );
        return;
      }
      stashRegistryDraft({ ...registryDraftForm(draft.form, record), id: record.id });
      navigate(
        { _tag: "Contact", ws: context.workspace.slug, id: record.id, mode: "edit" },
        { replace: true },
      );
    }),
  );
}

function lookupRegistry(
  context: ContactRequestContext,
  draft: ContactDraft,
  formRef: { current: ContactFormState },
  lookup: RegistryLookup,
  { api, i18n }: RequestServices,
  onApplied?: () => void,
) {
  const { lookupSequence, setLookingUpAres, setAresNotice } = lookup;
  const { setForm } = draft;
  return runFeatureEffect(
    Effect.gen(function* () {
      const started = beginLookup(context, draft, lookup);
      if (started === null) return;
      const { ico, sequence } = started;
      const res = yield* Effect.promise(() =>
        api.run((client) => client.registry.lookupCompany({ params: { ico } })),
      );
      if (lookupSequence.current !== sequence) return;
      setLookingUpAres(false);
      if (res._tag === "Ok") {
        const current = formRef.current;
        if (
          Str.toUpperCase(Str.trim(current.country)) === "CZ" &&
          normalizeIco(current.ico) === ico
        ) {
          const next = applyRegistryToForm(current, res.value);
          formRef.current = next;
          setForm(next);
          onApplied?.();
        }
        setAresNotice(registrySuccessNotice(ico, res.value, i18n));
        return;
      }
      setAresNotice(registryFailureNotice(ico, res.error, i18n));
    }),
  );
}

function registrySuccessNotice(
  ico: string,
  result: Parameters<typeof applyRegistryToForm>[1],
  { t, locale, local }: ReturnType<typeof useI18n>,
): RegistryNotice {
  if (result.terminatedOn === null) {
    return { ico, tone: "info", text: t("onboarding.wizard.entity.found") };
  }
  return {
    ico,
    tone: "warning",
    text: local({
      cs: `Subjekt byl ukončen dne ${formatDate({ locale, date: result.terminatedOn })}. Kontakt přesto můžete uložit.`,
      en: `Entity was terminated on ${formatDate({ locale, date: result.terminatedOn })}. You can still save.`,
      pl: `Podmiot zakończył działalność dnia ${formatDate({ locale, date: result.terminatedOn })}. Mimo to możesz zapisać kontakt.`,
      sk: `Subjekt zanikol dňa ${formatDate({ locale, date: result.terminatedOn })}. Kontakt môžete napriek tomu uložiť.`,
      uk: `Суб’єкт припинив діяльність ${formatDate({ locale, date: result.terminatedOn })}. Контакт усе одно можна зберегти.`,
      vi: `Chủ thể kinh doanh đã chấm dứt hoạt động vào ngày ${formatDate({ locale, date: result.terminatedOn })}. Bạn vẫn có thể lưu liên hệ.`,
    }),
  };
}

function registryFailureNotice(
  ico: string,
  error: UiError,
  { t, text }: ReturnType<typeof useI18n>,
): RegistryNotice {
  if (error._tag === "NotFound") {
    return { ico, tone: "warning", text: t("onboarding.wizard.entity.notFound") };
  }
  if (error._tag === "Unavailable") {
    return { ico, tone: "warning", text: t("onboarding.wizard.entity.aresDown") };
  }
  return { ico, tone: "error", text: text(describeError(error).text) };
}

function useContactAutosave(
  context: ContactRequestContext,
  draft: ContactDraft,
  formRef: { current: ContactFormState },
  services: RequestServices,
) {
  return useAutosave<ContactFormState, ContactRecord>({
    adapter: {
      write: (form, isCurrent) => {
        if (context.reviewing) return Effect.succeed({ _tag: "Stale" });
        context.attempted.current = form;
        return writeExistingContact(context, draft, form, services, isCurrent);
      },
    },
    getPayload: () => formRef.current,
    validate: () => {
      const errors = validateContactForm(formRef.current);
      return { valid: Rec.keys(errors).length === 0 };
    },
    onAcknowledged: (saved) => {
      formRef.current = { ...formRef.current, editingRevision: saved.revision };
    },
    onConfirmed: (saved) => {
      if (saved === undefined) return;
      context.contactRemote.set(saved);
      draft.setForm((prev) => ({ ...prev, editingRevision: saved.revision }));
    },
  });
}

function writeExistingContact(
  { contactId, workspace, editable }: ContactRequestContext,
  draft: ContactDraft,
  form: ContactFormState,
  { api, i18n }: RequestServices,
  isCurrent: () => boolean,
): Effect.Effect<AutosaveAdapterResult<ContactRecord>> {
  if (contactId === null || !editable || form.editingRevision === null) {
    return Effect.succeed({ _tag: "Confirmed" });
  }
  const expectedRevision = form.editingRevision;
  return Effect.promise(() =>
    api.store((store) =>
      store
        .write("contacts.update", {
          workspaceId: workspace.id,
          contactId,
          expectedRevision,
          payload: buildContactInput(form),
        })
        .pipe(
          Effect.flatMap(
            editorWrite({ store, scope: { _tag: "Workspace", workspaceId: workspace.id } }),
          ),
        ),
    ),
  ).pipe(
    Effect.map((result): AutosaveAdapterResult<ContactRecord> => {
      if (result._tag === "Ok") {
        if (result.value._tag === "Queued")
          return { _tag: "Queued", intentId: result.value.intent.id };
        const saved = parseContactView(result.value.value);
        return { _tag: "Confirmed", value: saved ?? undefined };
      }
      if (isCurrent()) contactSaveFailed(draft, i18n, result.error);
      return autosaveOutcomeFromError(result.error);
    }),
  );
}

function useSaveContact(
  context: ContactRequestContext,
  draft: ContactDraft,
  invalidateLookup: () => void,
  services: RequestServices,
) {
  const session = useSession();
  const owner =
    session.state.status === "signed-in"
      ? requestOwner([services.api.origin, session.state.user.id, context.workspace.id])
      : null;
  const [saving, setSaving] = useState(false);
  return {
    saving,
    onSave: () => saveContact(context, draft, invalidateLookup, services, owner, setSaving),
  };
}

function saveContact(
  context: ContactRequestContext,
  draft: ContactDraft,
  invalidateLookup: () => void,
  services: RequestServices,
  owner: ReturnType<typeof requestOwner> | null,
  setSaving: (saving: boolean) => void,
) {
  const { editable, savingRef, mounted } = context;
  const { form, staleRevision, setBannerError } = draft;
  const { t, local } = services.i18n;
  return runFeatureEffect(
    Effect.gen(function* () {
      if (!editable || savingRef.current || staleRevision) return;
      const validation = validateContactForm(form);
      if (Rec.keys(validation).length > 0) {
        draft.setClientErrors(validation);
        return;
      }
      savingRef.current = true;
      invalidateLookup();
      setSaving(true);
      setBannerError(null);
      draft.setServerIssues([]);
      draft.setStaleRevision(false);
      draft.setDuplicateIco(false);

      const result = yield* persistContact(context, form, services, owner).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            setBannerError(
              cause.pipe(Cause.squash, requestIntentFailure, isRequestIntentExpired)
                ? local(requestIntentReconciliationCopy)
                : t("error.unknown"),
            );
            return null;
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            savingRef.current = false;
            setSaving(false);
          }),
        ),
      );
      if (!mounted.current || result === null) return;
      if (result._tag === "Ok") {
        contactSaved(context, draft, services, result.value);
      } else {
        contactSaveFailed(draft, services.i18n, result.error);
      }
    }),
  );
}

function updateExistingContact(
  workspaceId: ContactRequestContext["workspace"]["id"],
  contactId: NonNullable<ContactRequestContext["contactId"]>,
  revision: number,
  payload: ReturnType<typeof buildContactInput>,
  api: RequestServices["api"],
) {
  return Effect.promise(() =>
    api.store((store) =>
      store
        .write("contacts.update", {
          workspaceId,
          contactId,
          expectedRevision: revision,
          payload,
        })
        .pipe(Effect.flatMap(unwrapWritten({ store, scope: { _tag: "Workspace", workspaceId } }))),
    ),
  );
}

function writeNewContact(
  api: RequestServices["api"],
  workspaceId: ContactRequestContext["workspace"]["id"],
  requestKey: string,
  payload: ReturnType<typeof buildContactInput>,
) {
  return Effect.promise(() =>
    api.store((store) =>
      store
        .write("contacts.create", {
          workspaceId,
          requestKey,
          payload,
        })
        .pipe(Effect.flatMap(unwrapWritten({ store, scope: { _tag: "Workspace", workspaceId } }))),
    ),
  );
}

const createNewContact = Effect.fn("createNewContact")(function* (
  workspaceId: ContactRequestContext["workspace"]["id"],
  payload: ReturnType<typeof buildContactInput>,
  { api, overlay, i18n: { t } }: RequestServices,
  owner: NonNullable<ReturnType<typeof requestOwner>>,
) {
  const operation = "contacts.create";
  const key = yield* Effect.promise(() => acquireRequestKey(owner, operation, payload));
  const created = yield* writeNewContact(api, workspaceId, key, payload);
  if (settlesRequestIntent(created)) {
    yield* Effect.promise(() => completeRequestKey(owner, operation, key)).pipe(
      Effect.catchCause(() => Effect.sync(() => overlay.toast(t("error.unknown")))),
    );
  }
  return created;
});

function persistContact(
  { contactId, workspace }: ContactRequestContext,
  form: ContactFormState,
  services: RequestServices,
  owner: ReturnType<typeof requestOwner> | null,
) {
  const payload = buildContactInput(form);
  if (contactId !== null) {
    if (form.editingRevision === null) return Effect.succeed(null);
    return updateExistingContact(
      workspace.id,
      contactId,
      form.editingRevision,
      payload,
      services.api,
    );
  }
  if (owner === null) return Effect.succeed(null);
  return createNewContact(workspace.id, payload, services, owner);
}

function contactSaved(
  { contactId, workspace, contactRemote }: ContactRequestContext,
  { setForm, setMode }: ContactDraft,
  { overlay, i18n: { t } }: RequestServices,
  value: Parameters<typeof parseContactView>[0],
) {
  const saved = parseContactView(value);
  overlay.toast(t("common.toast.saved"));
  if (saved === null) return;
  if (contactId === null) {
    navigate(
      { _tag: "Contact", ws: workspace.slug, id: saved.id, mode: "view" },
      { replace: true },
    );
    return;
  }
  contactRemote.set(saved);
  setForm(contactFormFromRecord(saved));
  setMode("view");
}

function contactSaveFailed(
  { setStaleRevision, setDuplicateIco, setServerIssues, setBannerError }: ContactDraft,
  { text }: ReturnType<typeof useI18n>,
  error: UiError,
) {
  const view = describeError(error);
  if (view.staleRevision) {
    setStaleRevision(true);
    return;
  }
  if (error._tag === "Conflict" && error.reason === "duplicate") {
    setDuplicateIco(true);
    return;
  }
  if (view.issues.length > 0) {
    setServerIssues(view.issues);
    return;
  }
  setBannerError(text(view.text));
}

function useArchiveContact(context: ContactRequestContext, services: RequestServices) {
  const [archiving, setArchiving] = useState(false);
  return { archiving, onArchive: () => archiveContact(context, services, setArchiving) };
}

function archiveContact(
  { editable, savingRef, contactId, contactRemote, workspace }: ContactRequestContext,
  { api, overlay, i18n: { t, text, local } }: RequestServices,
  setArchiving: (value: boolean) => void,
) {
  return runFeatureEffect(
    Effect.gen(function* () {
      if (
        !editable ||
        savingRef.current ||
        contactId === null ||
        contactRemote.state._tag !== "Ready" ||
        contactRemote.state.value === null
      ) {
        return;
      }
      const archivedContact = contactRemote.state.value;
      const confirmed = yield* Effect.promise(() =>
        overlay.confirm({
          title: `${t("common.action.archive")} ${archivedContact.name}?`,
          body: local({
            cs: "Kontakt se skryje z výběrů. Již vystavené doklady zůstanou zachovány.",
            en: "The contact will be hidden from pickers. Existing documents stay intact.",
            pl: "Kontakt zniknie z list wyboru. Wystawione już dokumenty pozostaną bez zmian.",
            sk: "Kontakt sa skryje z výberov. Už vystavené doklady zostanú zachované.",
            uk: "Контакт буде приховано зі списків вибору. Уже виставлені документи залишаться без змін.",
            vi: "Liên hệ sẽ bị ẩn khỏi danh sách chọn. Các chứng từ đã phát hành vẫn được giữ nguyên.",
          }),
          confirmLabel: t("common.action.archive"),
          cancelLabel: t("common.action.cancel"),
          destructive: true,
        }),
      );
      if (!confirmed) return;
      setArchiving(true);
      const res = yield* Effect.promise(() =>
        api.run((client) =>
          client.contacts.archive({ params: inWorkspace(workspace.id, { contactId }) }),
        ),
      );
      setArchiving(false);
      if (res._tag === "Ok") {
        overlay.toast(t("common.toast.archived", { name: archivedContact.name }));
        navigate({ _tag: "Contacts", ws: workspace.slug, query: {} }, { replace: true });
      } else {
        overlay.toast(text(describeError(res.error).text));
      }
    }),
  );
}

function useContactRegistryChanges(
  context: ContactRequestContext,
  draft: ContactDraft,
  services: RequestServices,
) {
  const [refreshingAres, setRefreshingAres] = useState(false);
  const [applyingAres, setApplyingAres] = useState(false);
  const [aresDiff, setAresDiff] = useState<RegistryPreview | null>(null);
  return {
    refreshingAres,
    applyingAres,
    aresDiff,
    onRefreshAres: () => refreshRegistry(context, services, setRefreshingAres, setAresDiff),
    onApplyAresDiff: () =>
      applyRegistryChanges(context, services, draft, aresDiff, setApplyingAres, setAresDiff),
    onDismissAresDiff: () => setAresDiff(null),
  };
}

function refreshRegistry(
  { editable, savingRef, contactRemote }: ContactRequestContext,
  { api, overlay, i18n: { text, local } }: RequestServices,
  setRefreshingAres: (value: boolean) => void,
  setAresDiff: (value: RegistryPreview | null) => void,
) {
  return runFeatureEffect(
    Effect.gen(function* () {
      if (
        !editable ||
        savingRef.current ||
        contactRemote.state._tag !== "Ready" ||
        contactRemote.state.value === null
      )
        return;
      const currentContact = contactRemote.state.value;
      const ico = currentContact.ico;
      if (ico === null) return;
      setRefreshingAres(true);
      const res = yield* Effect.promise(() =>
        api.run((client) => client.registry.lookupCompany({ params: { ico } })),
      );
      setRefreshingAres(false);
      if (res._tag === "Err") {
        overlay.toast(text(describeError(res.error).text));
        return;
      }
      const items = diffContactWithRegistry(currentContact, res.value);
      if (items.length === 0) {
        overlay.toast(
          local({
            cs: "Údaje z ARES jsou aktuální.",
            en: "Details are already up to date with ARES.",
            pl: "Dane z ARES są aktualne.",
            sk: "Údaje z ARES sú aktuálne.",
            uk: "Реквізити з ARES актуальні.",
            vi: "Thông tin đã khớp với ARES.",
          }),
        );
        return;
      }
      setAresDiff({
        result: res.value,
        items,
        contactId: currentContact.id,
        revision: currentContact.revision,
      });
    }),
  );
}

function applyRegistryChanges(
  { editable, savingRef, contactRemote, workspace }: ContactRequestContext,
  { api, overlay, i18n: { t, text } }: RequestServices,
  { setForm }: ContactDraft,
  aresDiff: RegistryPreview | null,
  setApplyingAres: (value: boolean) => void,
  setAresDiff: (value: RegistryPreview | null) => void,
) {
  return runFeatureEffect(
    Effect.gen(function* () {
      if (!editable || aresDiff === null || savingRef.current) return;
      savingRef.current = true;
      setApplyingAres(true);
      const res = yield* Effect.promise(() =>
        api
          .store((store) =>
            applyRegistryPreview({
              store,
              workspaceId: workspace.id,
              preview: aresDiff,
            }),
          )
          .finally(() => {
            savingRef.current = false;
            setApplyingAres(false);
          }),
      );
      if (res._tag === "Ok") {
        const updated = parseContactView(res.value);
        if (updated !== null) {
          contactRemote.set(updated);
          setForm(contactFormFromRecord(updated));
        }
        setAresDiff(null);
        overlay.toast(t("contacts.detail.refreshed"));
      } else {
        const error = describeError(res.error);
        overlay.toast(text(error.text));
        if (error.staleRevision || res.error._tag === "NotFound") {
          setAresDiff(null);
          contactRemote.reload();
        }
      }
    }),
  );
}

function lookupDuplicateContact(
  api: RequestServices["api"],
  workspaceId: ContactRequestContext["workspace"]["id"],
  contactId: ContactRequestContext["contactId"],
  ico: string,
) {
  return Effect.promise(() =>
    api.store((store) =>
      findActiveContactByIco({
        ico,
        excludedId: contactId,
        loadPage: (cursor) =>
          store
            .list({
              collection: "contacts",
              workspaceId,
              query: { text: ico, cursor: cursor ?? undefined },
            })
            .pipe(Effect.map((listed) => listed.value)),
      }),
    ),
  );
}

function openDuplicateContact(
  { contactId, workspace, mounted }: ContactRequestContext,
  { api, overlay, i18n: { t, text } }: RequestServices,
  draftIco: string,
) {
  return runFeatureEffect(
    Effect.gen(function* () {
      const ico = normalizeIco(draftIco);
      if (ico === "") return;
      const result = yield* lookupDuplicateContact(api, workspace.id, contactId, ico);
      if (!mounted.current) return;
      if (result._tag === "Err") {
        overlay.toast(text(describeError(result.error).text));
      } else if (result.value === null) {
        overlay.toast(t("error.notFound"));
      } else {
        navigate({ _tag: "Contact", ws: workspace.slug, id: result.value.id, mode: "view" });
      }
    }),
  );
}
