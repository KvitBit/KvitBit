import type { AddressBookView, ContactsBackendSetting } from "@kvitbit/api-contract";
import type { ApiResult, KvitbitApiClient } from "@kvitbit/ui-port/api";
import { idempotencyHeaders, ifMatchHeaders, inWorkspace } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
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
import { canEditWorkspaceSettings } from "./permissions";
import { formErrorFrom } from "./settings-feedback";

type Selection = { readonly kind: "new" } | { readonly kind: "book"; readonly id: string };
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
}: {
  readonly editable: boolean;
  readonly activeBookId: string | null;
}) {
  const { workspace } = useWorkspace();
  const { local, t } = useI18n();
  const [selection, select] = useState<Selection | null>(null);
  const books = useRemote(
    useCallback(
      (client: KvitbitApiClient) => client.addressBooks.list({ params: inWorkspace(workspace.id) }),
      [workspace.id],
    ),
  );
  const dismiss = () => select(null);
  const complete = () => {
    dismiss();
    books.reload();
  };

  if (selection?.kind === "new" && editable) {
    return <AddressBookEditor book={null} onCancel={dismiss} onComplete={complete} />;
  }
  if (selection?.kind === "book") {
    return (
      <AddressBookDetail
        id={selection.id}
        editable={editable}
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
      <RemoteView
        state={books.state}
        onRetry={books.reload}
        loading={<ListSkeleton rows={3} showLeading={false} />}
      >
        {(items) =>
          items.length === 0 ? (
            <EmptyState
              title={local({ cs: "Žádné připojené adresáře", en: "No connected address books" })}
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
                  onPress={() => select({ kind: "book", id: book.id })}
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

interface DetailActions {
  readonly onCancel: () => void;
  readonly onComplete: () => void;
}

function AddressBookDetail({
  id,
  editable,
  ...actions
}: DetailActions & {
  readonly id: string;
  readonly editable: boolean;
}) {
  const { workspace } = useWorkspace();
  const detail = useRemote(
    useCallback(
      (client: KvitbitApiClient) =>
        client.addressBooks.get({ params: inWorkspace(workspace.id, { bookId: id }) }),
      [workspace.id, id],
    ),
  );
  return (
    <>
      {detail.state._tag === "Ready" && editable ? null : (
        <BackToBooks onPress={actions.onCancel} />
      )}
      <RemoteView
        state={detail.state}
        onRetry={detail.reload}
        loading={<AddressBookDetailSkeleton editable={editable} />}
      >
        {(book) =>
          editable ? (
            <AddressBookEditor
              key={book.revision}
              book={book}
              onReload={detail.reload}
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

function AddressBookDetailSkeleton({ editable }: { readonly editable: boolean }) {
  return (
    <Card>
      {editable ? (
        <View className="gap-3">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-16 w-40" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-12 w-28" />
          <Skeleton className="h-12 w-24" />
          <Skeleton className="h-12 w-40" />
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
  ...actions
}: DetailActions & {
  readonly book: AddressBookView | null;
  readonly onReload?: () => void;
}) {
  const mutation = useAddressBookMutation(book, actions.onComplete);
  return (
    <View className="gap-3">
      {mutation.error !== null ? <Banner text={mutation.error} tone="error" /> : null}
      <AddressBookForm
        book={book}
        busy={mutation.busy}
        onSave={mutation.save}
        onRemove={mutation.remove}
        onCancel={actions.onCancel}
      />
      {mutation.error !== null && onReload !== undefined ? (
        <ReloadDetails onReload={onReload} disabled={mutation.busy !== null} />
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

function useAddressBookMutation(book: AddressBookView | null, onComplete: () => void) {
  const { workspace } = useWorkspace();
  const { state: session } = useSession();
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();
  const { busy, error, run } = useAddressBookOperation(onComplete);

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

function useAddressBookOperation(onComplete: () => void) {
  const { workspace } = useWorkspace();
  const i18n = useI18n();
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef<boolean>(false);

  const run = Effect.fn("address-books.mutate")(function* (
    action: "save" | "remove",
    work: () => Promise<ApiResult<unknown>>,
  ) {
    if (locked.current || !canEditWorkspaceSettings(workspace.role, workspace.closed)) return;
    locked.current = true;
    setBusy(action);
    setError(null);
    const result = yield* fromMobilePromise(work).pipe(
      Effect.option,
      Effect.ensuring(
        Effect.sync(() => {
          locked.current = false;
          setBusy(null);
        }),
      ),
    );
    if (result._tag === "None") {
      setError(
        i18n.local({
          cs: "Operace se nezdařila. Zkuste to znovu.",
          en: "The operation failed. Try again.",
        }),
      );
    } else if (result.value._tag === "Ok") {
      onComplete();
    } else {
      const feedback = formErrorFrom(result.value.error, i18n);
      const firstIssue = feedback.issues[0];
      setError(feedback.banner ?? (firstIssue !== undefined ? i18n.text(firstIssue.text) : null));
    }
  });

  return { busy, error, run };
}
