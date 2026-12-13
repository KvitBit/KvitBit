import { type ApiResult, err, UiError } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApi } from "../../runtime/api-runtime";
import { forkMobileEffect, fromMobilePromise } from "../../runtime/request-intent";

export type ServerPreview<A> =
  | { readonly _tag: "Off" }
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Ready"; readonly value: A }
  | { readonly _tag: "Failed"; readonly error: UiError; readonly retry?: () => void };

/**
 * `key` identifies the input and is compared with `===`: a string, or an immutable draft object.
 * A new key restarts the debounce and hides older results.
 */
export interface PreviewRequest<A, E> {
  readonly key: unknown;
  readonly call: (api: OnlineClient) => Effect.Effect<A, E, never>;
}

/** Rows in a totals preview (net, VAT, gross), so its loading state keeps the same height. */
export const TOTALS_ROWS = 3;

const DEBOUNCE = Duration.millis(300);

const off: ServerPreview<never> = { _tag: "Off" };
const loading: ServerPreview<never> = { _tag: "Loading" };

export const previewFromResult = <A>(result: ApiResult<A>): ServerPreview<A> =>
  result._tag === "Ok"
    ? { _tag: "Ready", value: result.value }
    : { _tag: "Failed", error: result.error };

/** Ready only while its result belongs to the current key; confirmations gate on this. */
export const isPreviewReady = <A>(
  preview: ServerPreview<A>,
): preview is Extract<ServerPreview<A>, { _tag: "Ready" }> => preview._tag === "Ready";

/**
 * Debounced server preview. Each result is stored with the key it was requested for, so a
 * response for an older input never shows as current, even when it arrives last.
 */
export function useServerPreview<A, E>(request: PreviewRequest<A, E> | null): ServerPreview<A> {
  const { run } = useApi();
  const key = request?.key ?? null;
  const callRef = useRef(request?.call);
  callRef.current = request?.call;
  const [settled, setSettled] = useState<{
    readonly key: unknown;
    readonly preview: ServerPreview<A>;
  } | null>(null);

  useEffect(() => {
    if (key === null) return;
    const fetchPreview: Effect.Effect<ServerPreview<A> | null> = Effect.sleep(DEBOUNCE).pipe(
      Effect.flatMap(() => {
        const call = callRef.current;
        return call === undefined
          ? Effect.succeed(null)
          : fromMobilePromise(() => run(call)).pipe(Effect.map(previewFromResult));
      }),
      Effect.orElseSucceed(() => previewFromResult<A>(err(UiError.offline))),
    );
    const fiber = forkMobileEffect(
      fetchPreview.pipe(
        Effect.tap((preview) =>
          Effect.sync(() => {
            if (preview !== null) setSettled({ key, preview });
          }),
        ),
      ),
    );
    return () => {
      fiber.pipe(Fiber.interrupt, forkMobileEffect);
    };
  }, [key, run]);

  if (key === null) return off;
  return settled?.key === key ? settled.preview : loading;
}

/** Builds the server preview request for a dialog's current, locally valid values. */
export type PreviewCall<V, A> = (
  values: V,
) => (api: OnlineClient) => Effect.Effect<A, unknown, never>;

/** Previews `values` while the dialog is open and its values pass local validation. */
export function useValuesPreview<V, A>(input: {
  readonly active: boolean;
  readonly values: V | null;
  readonly keyOf: (values: V) => string;
  readonly call: PreviewCall<V, A>;
}): ServerPreview<A> {
  const { active, values, keyOf, call } = input;
  const [attempt, setAttempt] = useState(0);
  const preview = useServerPreview(
    useMemo(() => {
      if (!active || values === null) return null;
      return { key: `${attempt}:${keyOf(values)}`, call: call(values) };
    }, [active, values, keyOf, call, attempt]),
  );
  return preview._tag === "Failed"
    ? { ...preview, retry: () => setAttempt((n) => n + 1) }
    : preview;
}
