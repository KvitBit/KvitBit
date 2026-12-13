import { describeError, type Remote, type UiError } from "@kvitbit/ui-port/api";
import * as Option from "effect/Option";
import type { ReactNode } from "react";
import { useI18n } from "../i18n/i18n-provider";
import { CachedReadNotice } from "./cached-read-notice";
import { Banner } from "./surface";

interface RemoteViewProps<A> {
  readonly state: Remote<A, UiError>;
  readonly onRetry?: () => void;
  readonly loading: ReactNode;
  readonly cachedNotice?: boolean;
  /** Omit stale data after failed live-only reads such as invitations and webhook secrets. */
  readonly preserveStaleOnFailure?: boolean;
  readonly children: (value: A) => ReactNode;
}

const cachedValueOf = <A,>(
  state: Remote<A, UiError>,
  preserveStaleOnFailure: boolean,
): A | undefined => {
  switch (state._tag) {
    case "Ready":
      return state.value;
    case "Loading":
      return Option.getOrUndefined(state.stale);
    case "Failed":
      return preserveStaleOnFailure ? Option.getOrUndefined(state.stale) : undefined;
    case "Idle":
      return undefined;
  }
};

// Keep the content in the same child slot through refresh failures. Inserting a
// banner ahead of an unkeyed form would remount it and lose unfinished input.
const content = (children: ReactNode, notice: ReactNode, banner: ReactNode = null) => (
  <>
    {banner}
    {notice}
    {children}
  </>
);

const renderFailed = <A,>(
  state: Extract<Remote<A, UiError>, { readonly _tag: "Failed" }>,
  props: RemoteViewProps<A>,
  notice: ReactNode,
  text: ReturnType<typeof useI18n>["text"],
  t: ReturnType<typeof useI18n>["t"],
): ReactNode => {
  const view = describeError(state.error);
  const banner = (
    <Banner
      text={text(view.text)}
      {...(props.onRetry !== undefined && view.retryable
        ? { action: { label: t("common.action.retry"), onPress: props.onRetry } }
        : {})}
    />
  );
  if (props.preserveStaleOnFailure === false || Option.isNone(state.stale)) return banner;
  return content(props.children(state.stale.value), notice, banner);
};

const renderRemote = <A,>(
  props: RemoteViewProps<A>,
  notice: ReactNode,
  text: ReturnType<typeof useI18n>["text"],
  t: ReturnType<typeof useI18n>["t"],
): ReactNode => {
  const { state } = props;
  switch (state._tag) {
    case "Idle":
      return null;
    case "Ready":
      return content(props.children(state.value), notice);
    case "Loading":
      return Option.match(state.stale, {
        onNone: () => props.loading,
        onSome: (value) => content(props.children(value), notice),
      });
    case "Failed":
      return renderFailed(state, props, notice, text, t);
  }
};

/** Renders a Remote: layout-matched loading skeleton, the value (stale while reloading), or a retryable banner on failure. */
export function RemoteView<A>(props: RemoteViewProps<A>) {
  const { text, t } = useI18n();
  const cachedValue = cachedValueOf(props.state, props.preserveStaleOnFailure !== false);
  const notice =
    props.cachedNotice === true && cachedValue !== undefined ? (
      <CachedReadNotice value={cachedValue} />
    ) : null;
  return renderRemote(props, notice, text, t);
}
