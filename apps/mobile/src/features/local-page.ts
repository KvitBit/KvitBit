import {
  PAGE_LIMIT,
  Paged,
  type Paged as PagedState,
  type PagedStep,
  pageQuery,
} from "@kvitbit/ui-port/api";
import * as Fn from "effect/Function";

export const localPageStep = <A, Q extends object>(page: PagedState<A, Q>): PagedStep<A, Q> => {
  const paged = { ...page, status: "loading_more" as const, seq: page.seq + 1 };
  return {
    paged,
    fetch: { seq: paged.seq, query: pageQuery(page.query, null, PAGE_LIMIT) },
  };
};

export const pageHasContinuation: {
  <A, Q>(localOffset: number | null): (page: PagedState<A, Q>) => boolean;
  <A, Q>(page: PagedState<A, Q>, localOffset: number | null): boolean;
} = Fn.dual(
  2,
  <A, Q>(page: PagedState<A, Q>, localOffset: number | null) =>
    localOffset !== null || Paged.hasMore(page),
);

export const pageContinuation: {
  <A, Q extends object>(
    localOffset: number | null,
  ): (page: PagedState<A, Q>) => PageContinuation<A, Q>;
  <A, Q extends object>(page: PagedState<A, Q>, localOffset: number | null): PageContinuation<A, Q>;
} = Fn.dual(2, <A, Q extends object>(page: PagedState<A, Q>, localOffset: number | null) => {
  const step = localOffset === null ? Paged.loadMore(page) : localPageStep(page);
  return localOffset === null ? { step } : { step, localOffset };
});

interface PageContinuation<A, Q extends object> {
  readonly step: PagedStep<A, Q>;
  readonly localOffset?: number;
}
