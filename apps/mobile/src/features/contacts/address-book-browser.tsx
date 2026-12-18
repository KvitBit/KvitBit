import { AddressBookId, ContactId, type WorkspaceSummary } from "@kvitbit/domain/contract";
import {
  describeError,
  idempotencyHeaders,
  inWorkspace,
  Paged,
  UiError,
} from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import { roleCan } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { type ApiRunner, useApi, useRemote } from "../../runtime/api-runtime";
import { runRequestIntent } from "../../runtime/request-intent";
import { useSession } from "../../session/session-provider";
import {
  Banner,
  Button,
  Card,
  EmptyState,
  ListRow,
  RemoteView,
  Skeleton,
  TextField,
} from "../../ui";
import { canWriteWorkspace } from "../dashboard/model";
import { requestOwner } from "../request-owner";
import { forkFeatureEffect } from "../ui-effect";
import { parseContactView } from "./model";

type CardPage = Effect.Success<ReturnType<OnlineClient["addressBooks"]["browse"]>>;
type BrowseCard = Extract<CardPage, { readonly items: readonly unknown[] }>["items"][number];
const decodeContactId = Schema.decodeOption(ContactId);
interface Book {
  readonly id: string;
  readonly name: string;
}
interface Query {
  readonly text?: string;
}
type PageStep = ReturnType<typeof Paged.init<BrowseCard, Query>>;

interface BrowserProps {
  readonly workspace: WorkspaceSummary;
  readonly onAdopted: () => void;
}

export function AddressBookBrowser({ workspace, onAdopted }: BrowserProps) {
  const { local } = useI18n();
  const [open, setOpen] = useState<boolean>(false);
  return (
    <>
      <Button
        kind="outlined"
        label={
          open
            ? local({
                en: "Hide address books",
                cs: "Skrýt adresáře",
                pl: "Ukryj książki adresowe",
                sk: "Skryť adresáre",
                uk: "Сховати адресні книги",
                vi: "Ẩn sổ địa chỉ",
              })
            : local({
                en: "Browse address books",
                cs: "Procházet adresáře",
                pl: "Przeglądaj książki adresowe",
                sk: "Prechádzať adresáre",
                uk: "Переглянути адресні книги",
                vi: "Duyệt sổ địa chỉ",
              })
        }
        onPress={() => setOpen((value) => !value)}
      />
      {open && <AddressBookChoices workspace={workspace} onAdopted={onAdopted} />}
    </>
  );
}

function AddressBookChoices({ workspace, onAdopted }: BrowserProps) {
  const { local, t } = useI18n();
  const { id, role, closed } = workspace;
  const load = useMemo(
    () =>
      (client: OnlineClient): Effect.Effect<ReadonlyArray<Book>, unknown> => {
        const params = inWorkspace(id);
        if (!closed && roleCan(role, "workspace.settings"))
          return client.addressBooks.list({ params });
        return Effect.map(client.addressBooks.getBackend({ params }), (setting) =>
          setting.backend === "builtin"
            ? []
            : [
                {
                  id: setting.addressBookId,
                  name: local({
                    en: "Workspace address book",
                    cs: "Adresář pracovního prostoru",
                    pl: "Książka adresowa przestrzeni roboczej",
                    sk: "Adresár pracovného priestoru",
                    uk: "Адресна книга робочого простору",
                    vi: "Sổ địa chỉ của không gian làm việc",
                  }),
                },
              ],
        );
      },
    [id, role, closed, local],
  );
  const remote = useRemote(load);
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <Card>
      <RemoteView
        state={remote.state}
        onRetry={remote.reload}
        loading={<BrowserSkeleton label={t("common.state.loading")} layout="selector" />}
      >
        {(books) =>
          books.length === 0 ? (
            <EmptyState
              title={local({
                en: "No address books available",
                cs: "Žádné dostupné adresáře",
                pl: "Brak dostępnych książek adresowych",
                sk: "Žiadne dostupné adresáre",
                uk: "Немає доступних адресних книг",
                vi: "Không có sổ địa chỉ nào",
              })}
            />
          ) : (
            <View className="gap-2">
              {Arr.map(books, (book) => (
                <Button
                  key={book.id}
                  kind={selected === book.id ? "tonal" : "outlined"}
                  label={book.name}
                  onPress={() => setSelected(book.id)}
                />
              ))}
              {selected !== null && Arr.some(books, (book) => book.id === selected) && (
                <BookCards
                  key={selected}
                  bookId={selected}
                  workspace={workspace}
                  onAdopted={onAdopted}
                />
              )}
            </View>
          )
        }
      </RemoteView>
    </Card>
  );
}

function useBrowsePages(workspaceId: WorkspaceSummary["id"], bookId: string) {
  const api = useApi();
  const [paged, setPaged] = useState(() => Paged.init<BrowseCard, Query>({}).paged);
  const current = useRef(paged);
  const run = useCallback(
    (step: PageStep) => {
      if (step.fetch === null) return;
      current.current = step.paged;
      setPaged(step.paged);
      const { seq, query } = step.fetch;
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() =>
            api.run((client) =>
              client.addressBooks.browse({
                params: inWorkspace(workspaceId, { bookId: AddressBookId.make(bookId) }),
                query,
              }),
            ),
          );
          const next = Paged.receive(current.current, seq, result);
          if (next.fetch !== null) {
            run(next);
            return;
          }
          current.current = next.paged;
          setPaged(next.paged);
        }),
      );
    },
    [api, workspaceId, bookId],
  );
  useEffect(() => {
    run(Paged.refresh(current.current));
  }, [run]);
  return {
    paged,
    search: (text: string) => run(Paged.setQuery(current.current, text === "" ? {} : { text })),
    retry: () => run(Paged.refresh(current.current)),
    more: () => run(Paged.loadMore(current.current)),
  };
}

function BookCards({ workspace, bookId, onAdopted }: BrowserProps & { readonly bookId: string }) {
  const { local, t } = useI18n();
  const { paged, search, retry, more } = useBrowsePages(workspace.id, bookId);
  const [query, setQuery] = useState("");
  return (
    <View className="gap-2">
      <TextField
        label={local({
          en: "Search this address book",
          cs: "Hledat v tomto adresáři",
          pl: "Szukaj w tej książce adresowej",
          sk: "Hľadať v tomto adresári",
          uk: "Шукати в цій адресній книзі",
          vi: "Tìm trong sổ địa chỉ này",
        })}
        value={query}
        onChangeText={setQuery}
        onSubmitEditing={() => search(Str.trim(query))}
        returnKeyType="search"
        action={
          <Button
            kind="outlined"
            label={t("common.field.search")}
            onPress={() => search(Str.trim(query))}
          />
        }
      />
      {Option.isSome(paged.error) && <ProviderError error={paged.error.value} retry={retry} />}
      {paged.status === "loading" && (
        <BrowserSkeleton
          label={t("common.state.loading")}
          layout={canWriteWorkspace(workspace) ? "writable" : "readable"}
        />
      )}
      {paged.status === "ready" && paged.items.length === 0 && (
        <EmptyState title={t("common.state.noMatches")} />
      )}
      {Arr.map(paged.items, (card) => (
        <SourceCard key={card.uid} workspace={workspace} card={card} onAdopted={onAdopted} />
      ))}
      {Paged.hasMore(paged) && (
        <Button
          kind="outlined"
          label={t("common.action.loadMore")}
          busy={paged.status === "loading_more"}
          disabled={paged.status === "failed"}
          onPress={more}
        />
      )}
    </View>
  );
}

export function ProviderError({
  error,
  retry,
}: {
  readonly error: UiError;
  readonly retry: () => void;
}) {
  const { text, t } = useI18n();
  const view = describeError(error);
  return (
    <Banner
      text={text(view.text)}
      {...(view.retryable ? { action: { label: t("common.action.retry"), onPress: retry } } : {})}
    />
  );
}

function SourceCard({ workspace, card, onAdopted }: BrowserProps & { readonly card: BrowseCard }) {
  const { local } = useI18n();
  const api = useApi();
  const { state } = useSession();
  const [adoptedId, setAdoptedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const active = useRef<boolean>(false);
  const [error, setError] = useState<UiError | null>(null);
  const contactId = Option.getOrNull(decodeContactId(adoptedId ?? card.contactId ?? ""));
  const open = (id: ContactId) =>
    navigate({ _tag: "Contact", ws: workspace.slug, id, mode: "view" });
  const adopt = () => {
    if (active.current || !canWriteWorkspace(workspace) || state.status !== "signed-in") return;
    const owner: string | null = requestOwner([api.origin, state.user.id, workspace.id]);
    if (owner === null) return;
    active.current = true;
    setBusy(true);
    setError(null);
    const { bookId, uid } = card;
    forkFeatureEffect(
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          adoptSourceCard(api, owner, workspace.id, { bookId, uid }),
        );
        active.current = false;
        setBusy(false);
        if (result._tag === "Err") setError(result.error);
        else {
          const contact = parseContactView(result.value);
          if (contact === null) setError(UiError.unexpected());
          else {
            setAdoptedId(contact.id);
            onAdopted();
          }
        }
      }),
    );
  };

  return (
    <View className="gap-2">
      <ListRow
        title={card.fn || card.org || card.uid}
        subtitle={Arr.join(card.emails, ", ")}
        {...(contactId === null ? {} : { onPress: () => open(contactId) })}
      />
      {contactId === null && canWriteWorkspace(workspace) && (
        <Button
          label={local({
            en: "Adopt contact",
            cs: "Převzít kontakt",
            pl: "Przejmij kontakt",
            sk: "Prevziať kontakt",
            uk: "Перейняти контакт",
            vi: "Tiếp nhận liên hệ",
          })}
          kind="outlined"
          busy={busy}
          onPress={adopt}
        />
      )}
      {error !== null && <ProviderError error={error} retry={adopt} />}
    </View>
  );
}

function adoptSourceCard(
  api: ApiRunner,
  owner: string,
  workspaceId: WorkspaceSummary["id"],
  source: Pick<BrowseCard, "bookId" | "uid">,
) {
  return runRequestIntent(owner, "addressBooks.adopt", source, (key) =>
    api.run((client) =>
      client.addressBooks.adopt({
        params: inWorkspace(workspaceId, { bookId: source.bookId }),
        headers: idempotencyHeaders(key),
        payload: { uid: source.uid },
      }),
    ),
  );
}

function BrowserSkeleton({
  label,
  layout,
}: {
  readonly label: string;
  readonly layout: "selector" | "readable" | "writable";
}) {
  const count = layout === "selector" ? 2 : 3;
  return (
    <View className="gap-2" accessibilityRole="progressbar" accessibilityLabel={label}>
      {Arr.map(
        Arr.makeBy(count, (index) => index),
        (index) => (
          <View key={index} className="gap-2">
            {layout !== "selector" && (
              <View className="min-h-16 justify-center gap-2 px-1 py-2">
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="h-3 w-1/2" />
              </View>
            )}
            {layout !== "readable" && <Skeleton className="h-12" />}
          </View>
        ),
      )}
    </View>
  );
}
