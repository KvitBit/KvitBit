import { describeError, err, UiError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import { useLayoutEffect, useRef } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { type StoreCall, useApi } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { useOverlay } from "../../ui";
import { runFeatureEffect } from "../ui-effect";

/** Only the latest explicit reload of the same, untouched draft may clear a conflict. */
export function useConflictReload({
  scope,
  draft,
}: {
  readonly scope: string;
  readonly draft: object | null;
}) {
  const api = useApi();
  const { text } = useI18n();
  const overlay = useOverlay();
  const pending = useRef<{ scope: string; draft: object | null } | null>(null);
  useLayoutEffect(
    () => () => {
      if (pending.current?.scope === scope && pending.current.draft === draft)
        pending.current = null;
    },
    [scope, draft],
  );

  return <A, E>(read: StoreCall<A, E>, accept: (value: A) => void) => {
    const request = { scope, draft };
    pending.current = request;
    runFeatureEffect(
      Effect.gen(function* () {
        const result = yield* fromMobilePromise(() => api.store(read)).pipe(
          Effect.orElseSucceed(() => err(UiError.offline)),
        );
        if (pending.current !== request) return;
        pending.current = null;
        if (result._tag === "Err") {
          overlay.toast(text(describeError(result.error).text));
          return;
        }
        accept(result.value);
      }),
    );
  };
}
