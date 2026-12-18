import type { ContactRole, Page, WorkspaceId, WorkspaceSummary } from "@kvitbit/domain/contract";
import {
  type ApiResult,
  describeError,
  err,
  Paged,
  type Paged as PagedState,
  UiError,
} from "@kvitbit/ui-port/api";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { Listed } from "@kvitbit/ui-port/local";
import type { Route } from "@kvitbit/ui-port/view-models";
import { canWriteWorkspace } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import Plus from "lucide-react-native/icons/plus";
import User from "lucide-react-native/icons/user";
import X from "lucide-react-native/icons/x";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { type ApiRunner, useApi, useStoreChanges } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import {
  Badge,
  Banner,
  Button,
  Card,
  type Choice,
  EmptyState,
  IconButton,
  ListRow,
  ListSkeleton,
  Screen,
  SegmentedChoice,
  SwitchRow,
  TextField,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { loadedPageCount } from "../shared/loaded-page-count";
import { forkFeatureEffect } from "../shared/ui-effect";
import { AddressBookBrowser } from "./address-book-browser";
import {
  type ContactQuery,
  type ContactRecord,
  contactSubtitle,
  filterVisibleContacts,
  loadContactsQuery,
  parseContactViews,
} from "./model";

type RoleFilter = "all" | ContactRole;

export interface ContactsListContentProps {
  readonly workspace: WorkspaceSummary;
  readonly searchText: string;
  readonly onChangeSearchText: (text: string) => void;
  readonly roleFilter: RoleFilter;
  readonly onChangeRoleFilter: (role: RoleFilter) => void;
  readonly showArchived: boolean;
  readonly onChangeShowArchived: (show: boolean) => void;
  readonly paged: PagedState<ContactRecord, ContactQuery>;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
  readonly onClearFilters: () => void;
  readonly onNavigate: (route: Route) => void;
}

export function ContactsListContent(props: ContactsListContentProps) {
  const { t } = useI18n();

  const roleChoices: ReadonlyArray<Choice<RoleFilter>> = useMemo(
    () => [
      { value: "all", label: t("common.state.all") },
      { value: "customer", label: t(enumKey({ name: "contactRole", value: "customer" })) },
      { value: "supplier", label: t(enumKey({ name: "contactRole", value: "supplier" })) },
    ],
    [t],
  );

  return (
    <View className="gap-4">
      <TextField
        label={t("common.field.search")}
        placeholder={t("contacts.list.search")}
        value={props.searchText}
        onChangeText={props.onChangeSearchText}
        returnKeyType="search"
        trailing={
          props.searchText !== "" ? (
            <IconButton
              icon={X}
              label={t("common.action.clear")}
              onPress={() => props.onChangeSearchText("")}
            />
          ) : undefined
        }
      />

      <SegmentedChoice
        label={t("common.field.role")}
        value={props.roleFilter}
        choices={roleChoices}
        onChange={props.onChangeRoleFilter}
      />

      <SwitchRow
        label={t("contacts.list.showArchived")}
        value={props.showArchived}
        onChange={props.onChangeShowArchived}
      />

      <ContactsSearchError error={props.paged.error} onRetry={props.onRetry} />
      <ContactsListResults {...props} />
      {Paged.hasMore(props.paged) && (
        <Button
          kind="outlined"
          label={t("common.action.loadMore")}
          busy={props.paged.status === "loading_more"}
          onPress={props.onLoadMore}
        />
      )}
    </View>
  );
}
function ContactsSearchError({
  error,
  onRetry,
}: {
  readonly error: ContactsListContentProps["paged"]["error"];
  readonly onRetry: () => void;
}) {
  const { t, text } = useI18n();
  if (Option.isNone(error)) return null;
  const view = describeError(error.value);
  return (
    <Banner
      text={text(view.text)}
      {...(view.retryable ? { action: { label: t("common.action.retry"), onPress: onRetry } } : {})}
    />
  );
}

function ContactsListResults(props: ContactsListContentProps) {
  const { t } = useI18n();
  const visible = useMemo(
    () => filterVisibleContacts(props.paged.items, props.showArchived),
    [props.paged.items, props.showArchived],
  );

  const hasFilters =
    Str.trim(props.searchText) !== "" || props.roleFilter !== "all" || props.showArchived;
  if (visible.length > 0) return <ContactRows {...props} visible={visible} />;
  if (props.paged.status === "loading") {
    return <ListSkeleton rows={5} label={t("common.state.loading")} />;
  }
  return <ContactsEmptyState {...props} hasFilters={hasFilters} />;
}

function ContactsEmptyState(
  props: Pick<ContactsListContentProps, "workspace" | "onNavigate" | "onClearFilters"> & {
    readonly hasFilters: boolean;
  },
) {
  const { t } = useI18n();
  const ws = props.workspace.slug;
  const writable = canWriteWorkspace(props.workspace);
  const { hasFilters } = props;

  return (
    <Card>
      {hasFilters ? (
        <EmptyState
          title={t("common.state.noMatches")}
          body={t("common.state.noMatchesHint")}
          action={{ label: t("common.action.clearFilters"), onPress: props.onClearFilters }}
        />
      ) : (
        <EmptyState
          title={t("contacts.list.empty.title")}
          body={t("contacts.list.empty.body")}
          {...(writable
            ? {
                action: {
                  label: t("contacts.list.empty.cta"),
                  onPress: () => props.onNavigate({ _tag: "Contact", ws, id: "new", mode: "edit" }),
                },
              }
            : {})}
        />
      )}
    </Card>
  );
}

function ContactRows(
  props: Pick<ContactsListContentProps, "workspace" | "onNavigate"> & {
    readonly visible: ReadonlyArray<ContactRecord>;
  },
) {
  const { t } = useI18n();
  const ws = props.workspace.slug;
  const { visible } = props;
  return (
    <Card density="list">
      {Arr.map(visible, (contact) => {
        const sub = contactSubtitle(contact);
        return (
          <ListRow
            key={contact.id}
            testID={`contact-row-${contact.id}`}
            leading={User}
            title={contact.name}
            {...(sub !== "" ? { subtitle: sub } : {})}
            badge={
              <View className="flex-row flex-wrap justify-end gap-1">
                {Arr.map(contact.roles, (role) => (
                  <Badge
                    key={role}
                    tone={role === "customer" ? "info" : "neutral"}
                    label={t(enumKey({ name: "contactRole", value: role }))}
                  />
                ))}
                {contact.archived && <Badge tone="draft" label={t("common.action.archive")} />}
              </View>
            }
            onPress={() => props.onNavigate({ _tag: "Contact", ws, id: contact.id, mode: "view" })}
          />
        );
      })}
    </Card>
  );
}

const buildQuery = (text: string, roleFilter: RoleFilter): ContactQuery => {
  const trimmed = Str.trim(text);
  if (trimmed === "") return roleFilter === "all" ? {} : { role: roleFilter };
  return roleFilter === "all" ? { text: trimmed } : { text: trimmed, role: roleFilter };
};

export function ContactsListScreen() {
  const { workspace } = useWorkspace();
  return <WorkspaceContactsList key={workspace.id} workspace={workspace} />;
}

type ContactPageStep = ReturnType<typeof Paged.init<ContactRecord, ContactQuery>>;

interface ContactPageScope {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
}

interface ContactPageSession {
  active: boolean;
  loadedPages: number;
  page: PagedState<ContactRecord, ContactQuery>;
  refresh: ReturnType<typeof loadedPageCount.beginRefresh> | null;
  readonly publish: (page: PagedState<ContactRecord, ContactQuery>) => void;
}

type ContactListResult = ApiResult<Listed<"contacts">>;

const mapContactListResult = (result: ContactListResult): ApiResult<Page<ContactRecord>> => {
  if (result._tag === "Err") return result;
  return {
    ...result,
    value: {
      items: parseContactViews(result.value.value.items),
      nextCursor: result.value.value.nextCursor,
    },
  };
};

const requestContactPage = Effect.fn("Contacts.requestPage")(function* (
  scope: ContactPageScope,
  session: ContactPageSession,
  step: ContactPageStep,
  countLoadedPage?: boolean,
): Effect.fn.Return<void> {
  const { fetch } = step;
  if (fetch === null) return;
  if (step.paged !== session.page) session.publish(step.paged);
  const result = yield* fromMobilePromise(() =>
    scope.api.store((store) =>
      store.list({
        collection: "contacts",
        workspaceId: scope.workspaceId,
        query: {
          text: fetch.query.text,
          role: fetch.query.role,
          cursor: fetch.query.cursor,
          limit: fetch.query.limit,
        },
        localAll: fetch.query.cursor === undefined,
      }),
    ),
  ).pipe(Effect.orElseSucceed(() => err(UiError.unexpected())));
  if (!session.active || fetch.seq !== session.page.seq) return;
  yield* handleContactPageResult(
    scope,
    session,
    step,
    fetch.seq,
    mapContactListResult(result),
    countLoadedPage,
  );
});

const handleContactPageResult = Effect.fn("Contacts.handlePageResult")(function* (
  scope: ContactPageScope,
  session: ContactPageSession,
  step: ContactPageStep,
  seq: number,
  result: ApiResult<Page<ContactRecord>>,
  countLoadedPage?: boolean,
): Effect.fn.Return<void> {
  const next = Paged.receive(session.page, seq, result);
  if (next.fetch !== null) {
    if (next.paged.status === "loading") {
      session.loadedPages = loadedPageCount.update(session.loadedPages, { _tag: "FirstPage" });
    }
    yield* requestContactPage(scope, session, next, countLoadedPage);
    return;
  }
  if (shouldCountContactPage(countLoadedPage, step, result)) {
    session.loadedPages = loadedPageCount.update(session.loadedPages, { _tag: "AppendPage" });
  }
  session.publish(next.paged);
});

const shouldCountContactPage = (
  countLoadedPage: boolean | undefined,
  step: ContactPageStep,
  result: ApiResult<Page<ContactRecord>>,
) => countLoadedPage !== false && step.paged.status === "loading_more" && result._tag === "Ok";

const refreshContactPages = Effect.fn("Contacts.refreshPages")(function* (
  scope: ContactPageScope,
  session: ContactPageSession,
): Effect.fn.Return<void> {
  const previous = session.page;
  const depth = loadedPageCount.beginRefresh(session);
  const pageCount = depth.requested;
  const first = Paged.refresh(session.page);
  session.publish(first.paged);
  session.refresh = depth;
  yield* requestContactPage(scope, session, first);
  if (session.refresh !== depth) return;
  let refreshedPages = session.page.status === "ready" ? 1 : 0;
  for (let index = 1; index < pageCount; index += 1) {
    if (session.page.status !== "ready" || !Paged.hasMore(session.page)) break;
    yield* requestContactPage(scope, session, Paged.loadMore(session.page), false);
    if (session.refresh !== depth) return;
    if (session.page.status === "ready") refreshedPages += 1;
  }
  if (session.page.status === "failed" && pageCount > 1) {
    session.loadedPages = loadedPageCount.update(session.loadedPages, {
      _tag: "Replay",
      pages: depth.completed,
    });
    session.page = { ...session.page, items: previous.items, nextCursor: previous.nextCursor };
  } else if (session.page.status === "ready") {
    session.loadedPages = loadedPageCount.update(session.loadedPages, {
      _tag: "Replay",
      pages: refreshedPages,
    });
  }
  session.refresh = null;
  session.publish(session.page);
});

const makeContactPageSession = (
  page: PagedState<ContactRecord, ContactQuery>,
  setPaged: Dispatch<SetStateAction<PagedState<ContactRecord, ContactQuery>>>,
): ContactPageSession => {
  const session: ContactPageSession = {
    active: false,
    loadedPages: 1,
    page,
    refresh: null,
    publish: (next) => {
      session.page = next;
      if (session.refresh === null) setPaged(next);
    },
  };
  return session;
};

const loadContactQuery = (
  scope: ContactPageScope,
  session: ContactPageSession,
  query: ContactQuery,
) => {
  session.active = true;
  session.refresh = null;
  session.loadedPages = 1;
  const step = loadContactsQuery({ current: session.page, query });
  session.publish(step.paged);
  if (step.fetch !== null) forkFeatureEffect(requestContactPage(scope, session, step));
  return () => {
    session.active = false;
  };
};

const refreshContactPageSession = (scope: ContactPageScope, session: ContactPageSession | null) => {
  if (session?.active === true) forkFeatureEffect(refreshContactPages(scope, session));
};

const loadMoreContactPageSession = (
  scope: ContactPageScope,
  session: ContactPageSession | null,
) => {
  if (session === null || !session.active) return;
  if (session.page.status !== "ready") return;
  const step = Paged.loadMore(session.page);
  session.publish(step.paged);
  if (step.fetch !== null) forkFeatureEffect(requestContactPage(scope, session, step));
};

function useContactPages(
  workspaceId: WorkspaceSummary["id"],
  searchText: string,
  roleFilter: RoleFilter,
) {
  const api = useApi();
  const scope = useMemo(() => ({ api, workspaceId }), [api, workspaceId]);
  const [paged, setPaged] = useState<PagedState<ContactRecord, ContactQuery>>(
    () => Paged.init<ContactRecord, ContactQuery>({}).paged,
  );
  const sessionRef = useRef<ContactPageSession | null>(null);
  if (sessionRef.current === null) {
    sessionRef.current = makeContactPageSession(paged, setPaged);
  }

  const refresh = useCallback(() => {
    refreshContactPageSession(scope, sessionRef.current);
  }, [scope]);

  useStoreChanges({
    filter: { workspaceId, collections: ["contacts"] },
    onChange: refresh,
  });

  useEffect(() => {
    const session = sessionRef.current;
    if (session === null) return;
    return loadContactQuery(scope, session, buildQuery(searchText, roleFilter));
  }, [scope, searchText, roleFilter]);

  const onLoadMore = useCallback(() => {
    loadMoreContactPageSession(scope, sessionRef.current);
  }, [scope]);

  return { paged, onRefresh: refresh, onLoadMore };
}

function WorkspaceContactsList({ workspace }: { readonly workspace: WorkspaceSummary }) {
  const { t } = useI18n();
  const writable = canWriteWorkspace(workspace);
  const [searchText, setSearchText] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [showArchived, setShowArchived] = useState(false);
  const { paged, onRefresh, onLoadMore } = useContactPages(workspace.id, searchText, roleFilter);

  const onClearFilters = useCallback(() => {
    setSearchText("");
    setRoleFilter("all");
    setShowArchived(false);
  }, []);

  return (
    <Screen
      title={t("contacts.list.title")}
      back="compact-only"
      onRefresh={onRefresh}
      refreshing={paged.status === "refreshing"}
      actions={
        writable ? (
          <IconButton
            icon={Plus}
            label={t("contacts.list.new")}
            onPress={() =>
              navigate({ _tag: "Contact", ws: workspace.slug, id: "new", mode: "edit" })
            }
          />
        ) : undefined
      }
    >
      <AddressBookBrowser workspace={workspace} onAdopted={onRefresh} />
      <ContactsListContent
        workspace={workspace}
        searchText={searchText}
        onChangeSearchText={setSearchText}
        roleFilter={roleFilter}
        onChangeRoleFilter={setRoleFilter}
        showArchived={showArchived}
        onChangeShowArchived={setShowArchived}
        paged={paged}
        onRetry={onRefresh}
        onLoadMore={onLoadMore}
        onClearFilters={onClearFilters}
        onNavigate={(route) => navigate(route)}
      />
    </Screen>
  );
}
