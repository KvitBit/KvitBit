import type { DocumentSummary, Page, WorkspaceId } from "@kvitbit/domain/contract";
import { type ApiResult, err, Paged, type PagedStep, Remote, UiError } from "@kvitbit/ui-port/api";
import type { Listed } from "@kvitbit/ui-port/local";
import type { DocumentListQuery } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { type ApiRunner, useApi, useStoreChanges } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { loadedPageCount } from "../shared/loaded-page-count";
import { pageContinuation, pageHasContinuation } from "../shared/local-page";
import { runFeatureEffect } from "../shared/ui-effect";
import { type DocumentSummaryView, parseDocumentSummary } from "./codecs";

type DocumentPageStep = PagedStep<DocumentSummaryView, DocumentListQuery>;
type DocumentPage = DocumentPageStep["paged"];
type ReportError = (error: UiError) => void;

interface PageActions {
  readonly reload: () => void;
  readonly loadMore: (reportError: ReportError) => void;
}

interface DocumentPageScope {
  readonly store: ApiRunner["store"];
  readonly workspaceId: WorkspaceId;
  readonly initial: DocumentPageStep;
}

interface PageSession {
  active: boolean;
  page: DocumentPage;
  loadedPages: number;
  nextLocalOffset: number | null;
  refresh: ReturnType<typeof loadedPageCount.beginRefresh> | null;
  readonly publish: (page: DocumentPage) => void;
}

const idlePageActions: PageActions = {
  reload: () => undefined,
  loadMore: () => undefined,
};

function decodePageResponse(
  response: ApiResult<Page<DocumentSummary>>,
): ApiResult<Page<DocumentSummaryView>> {
  if (response._tag === "Err") return response;
  return {
    ...response,
    value: { ...response.value, items: Arr.map(response.value.items, parseDocumentSummary) },
  };
}

function publishPageResult(
  page: DocumentPage,
  publish: (page: DocumentPage) => void,
  reportError?: ReportError,
) {
  if (reportError !== undefined && Option.isSome(page.error)) {
    publish({ ...page, status: "ready", error: Option.none() });
    reportError(page.error.value);
  } else {
    publish(page);
  }
}

function pageRemote(page: DocumentPage): Remote<ReadonlyArray<DocumentSummaryView>> {
  if (page.status === "loading") return Remote.load(Remote.idle);
  if (Option.isSome(page.error)) {
    const stale = page.items.length === 0 ? Remote.idle : Remote.ready(page.items);
    return Remote.fail(stale, page.error.value);
  }
  return Remote.ready(page.items);
}

type DocumentListResult = ApiResult<Listed<"documents">>;

const readDocumentPage = (
  scope: DocumentPageScope,
  query: NonNullable<DocumentPageStep["fetch"]>["query"],
  localOffset?: number,
) => {
  const resolvedOffset = localOffset ?? (query.cursor === undefined ? 0 : undefined);
  const request =
    resolvedOffset === undefined
      ? { collection: "documents" as const, workspaceId: scope.workspaceId, query }
      : {
          collection: "documents" as const,
          workspaceId: scope.workspaceId,
          query,
          localOffset: resolvedOffset,
        };
  return fromMobilePromise(() => scope.store((store) => store.list(request))).pipe(
    Effect.orElseSucceed(() => err(UiError.unexpected())),
  );
};

const mapDocumentListResult = (
  result: DocumentListResult,
  session: PageSession,
): ApiResult<Page<DocumentSummary>> => {
  if (result._tag === "Err") return result;
  session.nextLocalOffset =
    result.value.source === "cache" ? (result.value.nextLocalOffset ?? null) : null;
  return { ...result, value: result.value.value };
};

const requestPage = Effect.fn("request")(function* (
  scope: DocumentPageScope,
  session: PageSession,
  step: DocumentPageStep,
  reportError?: ReportError,
  countLoadedPage?: boolean,
  localOffset?: number,
): Effect.fn.Return<void> {
  const { fetch } = step;
  if (fetch === null) return;
  if (step.paged !== session.page) session.publish(step.paged);

  const result = yield* readDocumentPage(scope, fetch.query, localOffset);
  if (!session.active || fetch.seq !== session.page.seq) return;
  yield* handleDocumentPageResult(
    scope,
    session,
    step,
    fetch.seq,
    decodePageResponse(mapDocumentListResult(result, session)),
    reportError,
    countLoadedPage,
  );
});

const handleDocumentPageResult = Effect.fn("handlePageResult")(function* (
  scope: DocumentPageScope,
  session: PageSession,
  step: DocumentPageStep,
  seq: number,
  response: ApiResult<Page<DocumentSummaryView>>,
  reportError?: ReportError,
  countLoadedPage?: boolean,
): Effect.fn.Return<void> {
  const received = Paged.receive(session.page, seq, response);
  if (received.fetch !== null) {
    if (received.paged.status === "loading") {
      session.loadedPages = loadedPageCount.update(session.loadedPages, { _tag: "FirstPage" });
    }
    yield* requestPage(scope, session, received, reportError, countLoadedPage);
    return;
  }
  if (shouldCountDocumentPage(countLoadedPage, step, response)) {
    session.loadedPages = loadedPageCount.update(session.loadedPages, { _tag: "AppendPage" });
  }
  publishPageResult(received.paged, session.publish, reportError);
});

const shouldCountDocumentPage = (
  countLoadedPage: boolean | undefined,
  step: DocumentPageStep,
  response: ApiResult<Page<DocumentSummaryView>>,
) => countLoadedPage !== false && step.paged.status === "loading_more" && response._tag === "Ok";

const refreshLoadedPages = Effect.fn("refreshLoadedPages")(function* (
  scope: DocumentPageScope,
  session: PageSession,
): Effect.fn.Return<void> {
  const priorPage = session.page;
  const depth = loadedPageCount.beginRefresh(session);
  const pageCount = depth.requested;
  const first = Paged.refresh(session.page);
  session.publish(first.paged);
  session.refresh = depth;
  yield* requestPage(scope, session, first);
  if (session.refresh !== depth) return;
  let refreshedPages = session.page.status === "ready" ? 1 : 0;
  for (let index = 1; index < pageCount; index += 1) {
    if (session.page.status !== "ready") break;
    if (!pageHasContinuation(session.page, session.nextLocalOffset)) break;
    const continuation = pageContinuation(session.page, session.nextLocalOffset);
    yield* requestPage(
      scope,
      session,
      continuation.step,
      undefined,
      false,
      continuation.localOffset,
    );
    if (session.refresh !== depth) return;
    if (session.page.status === "ready") refreshedPages += 1;
  }
  if (session.page.status === "failed" && pageCount > 1) {
    session.loadedPages = loadedPageCount.update(session.loadedPages, {
      _tag: "Replay",
      pages: depth.completed,
    });
    session.page = { ...session.page, items: priorPage.items, nextCursor: priorPage.nextCursor };
  } else if (session.page.status === "ready") {
    session.loadedPages = loadedPageCount.update(session.loadedPages, {
      _tag: "Replay",
      pages: refreshedPages,
    });
  }
  session.refresh = null;
  session.publish(session.page);
});

export function useDocumentPages({
  workspaceId,
  query,
}: {
  readonly workspaceId: WorkspaceId;
  readonly query: DocumentListQuery;
}) {
  const { store } = useApi();
  const scope = useMemo(
    () => ({
      store,
      workspaceId,
      initial: Paged.init<DocumentSummaryView, DocumentListQuery>(query),
    }),
    [store, workspaceId, query],
  );
  const [result, setResult] = useState<{
    readonly scope: typeof scope;
    readonly page: DocumentPage;
    readonly nextLocalOffset: number | null;
  }>(() => ({
    scope,
    page: scope.initial.paged,
    nextLocalOffset: null,
  }));
  const actions = useRef(idlePageActions);

  useLayoutEffect(() => {
    const session: PageSession = {
      active: true,
      page: scope.initial.paged,
      loadedPages: 1,
      nextLocalOffset: null,
      refresh: null,
      publish: (next) => {
        session.page = next;
        if (session.refresh === null)
          setResult({ scope, page: next, nextLocalOffset: session.nextLocalOffset });
      },
    };

    actions.current = {
      reload: () => {
        runFeatureEffect(refreshLoadedPages(scope, session));
      },
      loadMore: (reportError) => {
        if (session.page.status !== "ready") return;
        if (!pageHasContinuation(session.page, session.nextLocalOffset)) return;
        const continuation = pageContinuation(session.page, session.nextLocalOffset);
        runFeatureEffect(
          requestPage(
            scope,
            session,
            continuation.step,
            reportError,
            undefined,
            continuation.localOffset,
          ),
        );
      },
    };
    runFeatureEffect(requestPage(scope, session, scope.initial));
    return () => {
      session.active = false;
      actions.current = idlePageActions;
    };
  }, [scope]);

  useStoreChanges({
    filter: { workspaceId, collections: ["documents"] },
    onChange: () => actions.current.reload(),
  });

  // A query change immediately hides the previous rows, even before the new request starts.
  const page = result.scope === scope ? result.page : scope.initial.paged;
  return {
    state: pageRemote(page),
    refreshing: page.status === "refreshing",
    hasMore:
      page.status !== "failed" &&
      (Paged.hasMore(page) || (result.scope === scope && result.nextLocalOffset !== null)),
    loadingMore: page.status === "loading_more",
    reload: () => actions.current.reload(),
    loadMore: (reportError: ReportError) => actions.current.loadMore(reportError),
  };
}
