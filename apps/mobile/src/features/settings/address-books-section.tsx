import type { AddressBookView, ContactsBackendSetting } from "@kvitbit/api-contract";
import type { ApiResult, KvitbitApiClient, UiError } from "@kvitbit/ui-port/api";
import { idempotencyHeaders, ifMatchHeaders, inWorkspace } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { usePreventRemove } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { useApi, useRemote } from "../../runtime/api-runtime";
import { fromMobilePromise, runRequestIntent } from "../../runtime/request-intent";
import { useSession } from "../../session/session-provider";
import {
  Banner,
  Button,
  Card,
  EmptyState,
  ListRow,
  RemoteView,
  Section,
  Text,
  useOverlay,
} from "../../ui";
import { ListSkeleton, Skeleton } from "../../ui/skeleton";
import { useWorkspace } from "../../workspace/workspace-provider";
import { requestOwner } from "../request-owner";
import { forkFeatureEffect } from "../ui-effect";
import type { addressBookPayload } from "./address-book-draft";
import { AddressBookForm } from "./address-book-form";
import { canEditWorkspaceSettings, canSwitchContactsBackend } from "./permissions";
import { type FormErrorState, formErrorFrom, noFormError } from "./settings-feedback";

type Selection =
  | { readonly kind: "new" }
  | { readonly kind: "book"; readonly book: Pick<AddressBookView, "id" | "hasCredentials"> };
type Payload = NonNullable<ReturnType<typeof addressBookPayload>>;

export function AddressBooksSection() {
  const { workspace } = useWorkspace();
  const { local } = useI18n();
  const backend = useRemote(
    useCallback(
      (client: KvitbitApiClient) =>
        client.addressBooks.getBackend({ params: inWorkspace(workspace.id) }),
      [workspace.id],
    ),
  );
  const backendSetting = backend.state._tag === "Ready" ? backend.state.value : null;
  const activeBookId = backendSetting?.backend === "byo" ? backendSetting.addressBookId : null;
  const canReadBooks = canEditWorkspaceSettings(workspace.role, false);

  return (
    <Section title={local({ cs: "Adresáře", en: "Address books" })}>
      <RemoteView
        state={backend.state}
        onRetry={backend.reload}
        loading={<Skeleton className="h-5 w-56" />}
      >
        {(setting) => <BackendLabel setting={setting} />}
      </RemoteView>
      {canReadBooks ? (
        <AddressBookManager
          key={workspace.id}
          editable={!workspace.closed}
          activeBookId={activeBookId}
          backendReady={backendSetting !== null}
          onBackendChanged={backend.reload}
        />
      ) : null}
    </Section>
  );
}

function BackendLabel({ setting }: { readonly setting: ContactsBackendSetting }) {
  const { local } = useI18n();
  const copy =
    setting.backend === "builtin"
      ? { cs: "Zdroj kontaktů: vestavěný adresář", en: "Contact source: built-in address book" }
      : {
          cs: `Zdroj kontaktů: připojený adresář (${setting.addressBookId})`,
          en: `Contact source: connected address book (${setting.addressBookId})`,
        };
  return <Text variant="bodyMedium">{local(copy)}</Text>;
}

function AddressBookManager({
  editable,
  activeBookId,
  backendReady,
  onBackendChanged,
}: {
  readonly editable: boolean;
  readonly activeBookId: string | null;
  readonly backendReady: boolean;
  readonly onBackendChanged: () => void;
}) {
  const { workspace } = useWorkspace();
  const { local, t } = useI18n();
  const backendSwitch = useBackendSwitch(onBackendChanged);
  const canSwitch = backendReady && canSwitchContactsBackend(workspace.role, workspace.closed);
  const [selection, select] = useState<Selection | null>(null);
  const books = useRemote(
    useCallback(
      (client: KvitbitApiClient) => client.addressBooks.list({ params: inWorkspace(workspace.id) }),
      [workspace.id],
    ),
  );
  const { dismiss, discardThen, setDirty, setSaving } = useAddressBookBack(selection !== null, () =>
    select(null),
  );
  const complete = () => {
    select(null);
    books.reload();
  };

  if (selection?.kind === "new" && editable) {
    return (
      <AddressBookEditor
        book={null}
        onCancel={dismiss}
        onComplete={complete}
        onDirty={setDirty}
        onSaving={setSaving}
        discardThen={discardThen}
      />
    );
  }
  if (selection?.kind === "book") {
    return (
      <AddressBookDetail
        id={selection.book.id}
        hasCredentials={selection.book.hasCredentials}
        editable={editable}
        removable={backendReady && selection.book.id !== activeBookId}
        backendSwitch={
          canSwitch && selection.book.id !== activeBookId
            ? { ...backendSwitch, use: () => backendSwitch.use(selection.book.id) }
            : null
        }
        onDirty={setDirty}
        onSaving={setSaving}
        discardThen={discardThen}
        onCancel={dismiss}
        onComplete={complete}
      />
    );
  }

  return (
    <>
      {editable ? (
        <Button
          label={local({ cs: "Připojit adresář", en: "Connect address book" })}
          onPress={() => select({ kind: "new" })}
        />
      ) : null}
      {canSwitch && activeBookId !== null ? (
        <BackendSwitchButton
          {...backendSwitch}
          use={() => backendSwitch.use(null)}
          label={local({ cs: "Použít vestavěný adresář", en: "Use the built-in address book" })}
        />
      ) : null}
      <RemoteView
        state={books.state}
        onRetry={books.reload}
        loading={<ListSkeleton rows={3} showLeading={false} />}
      >
        {(items) =>
          items.length === 0 ? (
            <EmptyState
              title={local({ cs: "Zatím nemáte žádné adresáře", en: "No address books yet" })}
            />
          ) : (
            <Card>
              {Arr.map(items, (book) => (
                <ListRow
                  key={book.id}
                  title={
                    book.id === activeBookId
                      ? local({
                          cs: `${book.name} (zdroj kontaktů)`,
                          en: `${book.name} (contact source)`,
                        })
                      : book.name
                  }
                  subtitle={book.kind === "carddav" ? "CardDAV" : "VCF"}
                  onPress={() => select({ kind: "book", book })}
                />
              ))}
            </Card>
          )
        }
      </RemoteView>
      {editable ? null : <Banner text={t("settings.readOnly")} tone="info" />}
    </>
  );
}

function useAddressBookBack(open: boolean, close: () => void) {
  const { local, t } = useI18n();
  const overlay = useOverlay();
  const dirty = useRef<boolean>(false);
  const saving = useRef<boolean>(false);
  const confirmDiscard = Effect.fn("address-books.confirmDiscard")(function* (action: () => void) {
    if (saving.current) return;
    if (dirty.current) {
      const confirmed = yield* Effect.promise(() =>
        overlay.confirm({
          title: local({ cs: "Zahodit změny?", en: "Discard changes?" }),
          body: local({
            cs: "Neuložené změny adresáře budou ztraceny.",
            en: "Unsaved address book changes will be lost.",
          }),
          confirmLabel: t("common.action.discard"),
          cancelLabel: t("common.action.cancel"),
          destructive: true,
        }),
      );
      if (!confirmed) return;
    }
    dirty.current = false;
    action();
  });
  const discardThen = (action: () => void) => forkFeatureEffect(confirmDiscard(action));
  const dismiss = () => discardThen(close);
  usePreventRemove(open, dismiss);
  const setDirty = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);
  const setSaving = useCallback((value: boolean) => {
    saving.current = value;
  }, []);
  return { dismiss, discardThen, setDirty, setSaving };
}

interface DetailActions {
  readonly onCancel: () => void;
  readonly onComplete: () => void;
  readonly onDirty: (dirty: boolean) => void;
  readonly onSaving: (saving: boolean) => void;
  readonly discardThen: (action: () => void) => void;
}

interface BackendSwitch {
  readonly busy: boolean;
  readonly error: string | null;
  readonly use: () => void;
}

/** Switches the contacts backend to `bookId`, or to the built-in book for `null` (owner only). */
function useBackendSwitch(onSwitched: () => void) {
  const { workspace } = useWorkspace();
  const api = useApi();
  const { local } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef<boolean>(false);
  const run = Effect.fn("address-books.setBackend")(function* (bookId: string | null) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    const payload: ContactsBackendSetting =
      bookId === null ? { backend: "builtin" } : { backend: "byo", addressBookId: bookId };
    const result = yield* fromMobilePromise(() =>
      api.run((client) =>
        client.addressBooks.setBackend({ params: inWorkspace(workspace.id), payload }),
      ),
    ).pipe(
      Effect.option,
      Effect.ensuring(
        Effect.sync(() => {
          locked.current = false;
          setBusy(false);
        }),
      ),
    );
    if (result._tag === "Some" && result.value._tag === "Ok") {
      onSwitched();
      return;
    }
    setError(
      local({
        cs: "Zdroj kontaktů se nepodařilo změnit. Zkuste to znovu.",
        en: "The contact source could not be changed. Try again.",
      }),
    );
  });
  return { busy, error, use: (bookId: string | null) => forkFeatureEffect(run(bookId)) };
}

function BackendSwitchButton({
  busy,
  error,
  use,
  label,
}: BackendSwitch & { readonly label: string }) {
  return (
    <>
      {error === null ? null : <Banner text={error} tone="error" />}
      <Button kind="outlined" label={label} disabled={busy} onPress={use} />
    </>
  );
}

function AddressBookDetail({
  id,
  hasCredentials,
  editable,
  removable,
  backendSwitch,
  ...actions
}: DetailActions & {
  readonly id: string;
  readonly hasCredentials: boolean;
  readonly editable: boolean;
  readonly removable: boolean;
  readonly backendSwitch: BackendSwitch | null;
}) {
  const { local } = useI18n();
  const { workspace } = useWorkspace();
  const detail = useRemote(
    useCallback(
      (client: KvitbitApiClient) =>
        client.addressBooks.get({ params: inWorkspace(workspace.id, { bookId: id }) }),
      [workspace.id, id],
    ),
  );
  const reload = () => actions.discardThen(detail.reload);
  return (
    <>
      <BackToBooks onPress={actions.onCancel} />
      {backendSwitch === null ? null : (
        <BackendSwitchButton
          {...backendSwitch}
          label={local({ cs: "Použít jako zdroj kontaktů", en: "Use as contact source" })}
        />
      )}
      <RemoteView
        state={detail.state}
        onRetry={reload}
        loading={
          <AddressBookDetailSkeleton
            editable={editable}
            removable={removable}
            hasCredentials={hasCredentials}
          />
        }
      >
        {(book) =>
          editable ? (
            <AddressBookEditor
              key={book.revision}
              book={book}
              onReload={reload}
              reloading={detail.state._tag === "Loading"}
              removable={removable}
              {...actions}
            />
          ) : (
            <Card>
              <Text variant="titleMedium">{book.name}</Text>
              <Text variant="bodyMedium">{book.url}</Text>
            </Card>
          )
        }
      </RemoteView>
    </>
  );
}

function AddressBookDetailSkeleton({
  hasCredentials,
  editable,
  removable,
}: {
  readonly hasCredentials: boolean;
  readonly editable: boolean;
  readonly removable: boolean;
}) {
  return (
    <Card>
      {editable ? (
        <View className="gap-3">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-16 w-40" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className={hasCredentials ? "h-24 w-full" : "h-20 w-full"} />
          <Skeleton className="h-20 w-full" />
          {hasCredentials ? <Skeleton className="h-12 w-64" /> : null}
          <Skeleton className="h-12 w-28" />
          {removable ? <Skeleton className="h-12 w-40" /> : null}
        </View>
      ) : (
        <>
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-5 w-56" />
        </>
      )}
    </Card>
  );
}

function AddressBookEditor({
  book,
  onReload,
  reloading = false,
  ...actions
}: DetailActions & {
  readonly book: AddressBookView | null;
  readonly onReload?: () => void;
  readonly reloading?: boolean;
  readonly removable?: boolean;
}) {
  const mutation = useAddressBookMutation(book, actions.onComplete, actions.onSaving);
  return (
    <View className="gap-3">
      {mutation.error.banner !== null ? <Banner text={mutation.error.banner} tone="error" /> : null}
      <AddressBookForm
        book={book}
        busy={mutation.busy}
        reloading={reloading}
        onSave={mutation.save}
        onRemove={mutation.remove}
        removable={actions.removable !== false}
        onDirty={actions.onDirty}
        onCancel={actions.onCancel}
      />
      {mutation.error.staleRevision && onReload !== undefined ? (
        <ReloadDetails
          onReload={onReload}
          disabled={reloading === true || mutation.busy !== null}
        />
      ) : null}
    </View>
  );
}

function BackToBooks({ onPress }: { readonly onPress: () => void }) {
  const { local } = useI18n();
  return (
    <Button
      kind="text"
      label={local({ cs: "Zpět na adresáře", en: "Back to address books" })}
      onPress={onPress}
    />
  );
}

function ReloadDetails({
  onReload,
  disabled,
}: {
  readonly onReload: () => void;
  readonly disabled: boolean;
}) {
  const { local } = useI18n();
  return (
    <Button
      kind="text"
      disabled={disabled}
      label={local({ cs: "Načíst údaje znovu", en: "Reload details" })}
      onPress={onReload}
    />
  );
}

function useAddressBookMutation(
  book: AddressBookView | null,
  onComplete: () => void,
  onSaving: (saving: boolean) => void,
) {
  const { workspace } = useWorkspace();
  const { state: session } = useSession();
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();
  const { busy, error, run } = useAddressBookOperation(onComplete, onSaving);

  function save(payload: Payload) {
    if (book !== null) {
      forkFeatureEffect(
        run("save", () =>
          api.run((client) =>
            client.addressBooks.update({
              params: inWorkspace(workspace.id, { bookId: book.id }),
              headers: ifMatchHeaders(book.revision),
              payload,
            }),
          ),
        ),
      );
      return;
    }
    if (session.status !== "signed-in") return;
    const owner = requestOwner([api.origin, session.user.id, workspace.id]);
    if (owner === null) return;
    forkFeatureEffect(
      run("save", () =>
        runRequestIntent(owner, "addressBooks/create", payload, (key) =>
          api.run((client) =>
            client.addressBooks.create({
              params: inWorkspace(workspace.id),
              headers: idempotencyHeaders(key),
              payload,
            }),
          ),
        ),
      ),
    );
  }

  const remove = Effect.fn("address-books.remove")(function* () {
    if (book === null) return;
    const confirmed = yield* Effect.promise(() =>
      overlay.confirm({
        title: i18n.local({ cs: "Odebrat adresář?", en: "Remove address book?" }),
        body: book.name,
        confirmLabel: i18n.local({ cs: "Odebrat", en: "Remove" }),
        cancelLabel: i18n.t("common.action.cancel"),
        destructive: true,
      }),
    );
    if (!confirmed) return;
    yield* run("remove", () =>
      api.run((client) =>
        client.addressBooks.remove({
          params: inWorkspace(workspace.id, { bookId: book.id }),
          headers: ifMatchHeaders(book.revision),
        }),
      ),
    );
  });

  return { busy, error, save, remove: () => forkFeatureEffect(remove()) };
}

function useAddressBookOperation(onComplete: () => void, onSaving: (saving: boolean) => void) {
  const { workspace } = useWorkspace();
  const i18n = useI18n();
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<FormErrorState>(noFormError);
  const locked = useRef<boolean>(false);

  const run = Effect.fn("address-books.mutate")(function* (
    action: "save" | "remove",
    work: () => Promise<ApiResult<unknown>>,
  ) {
    if (locked.current || !canEditWorkspaceSettings(workspace.role, workspace.closed)) return;
    locked.current = true;
    setBusy(action);
    setError(noFormError);
    onSaving(true);
    const result = yield* fromMobilePromise(work).pipe(
      Effect.option,
      Effect.ensuring(
        Effect.sync(() => {
          locked.current = false;
          setBusy(null);
          onSaving(false);
        }),
      ),
    );
    if (result._tag === "None") {
      setError({
        ...noFormError,
        banner: i18n.local({
          cs: "Operace se nezdařila. Zkuste to znovu.",
          en: "The operation failed. Try again.",
        }),
      });
    } else if (result.value._tag === "Ok") {
      onComplete();
    } else {
      setError(addressBookError(result.value.error, i18n));
    }
  });

  return { busy, error, run };
}

function addressBookError(error: UiError, i18n: I18n): FormErrorState {
  if (
    error._tag === "Invalid" &&
    Arr.some<Extract<UiError, { _tag: "Invalid" }>["issues"][number]>(
      error.issues,
      (issue) => issue.params?.["reason"] === "in_use",
    )
  ) {
    return {
      ...noFormError,
      banner: i18n.local({
        cs: "Adresář nelze odebrat, protože se používá jako zdroj kontaktů nebo obsahuje propojené kontakty.",
        en: "This address book is in use as a contact source or has linked contacts.",
      }),
    };
  }
  const feedback = formErrorFrom(error, i18n);
  const firstIssue = feedback.issues[0];
  return {
    ...feedback,
    banner: feedback.banner ?? (firstIssue !== undefined ? i18n.text(firstIssue.text) : null),
  };
}
