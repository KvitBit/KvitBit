/**
 * `DeliveryShareLinksLive`: implements the narrow `DeliveryShareLinks` port for
 * `documents/deliveries` without leaking `ShareLinksRepo` or `ShareLinkKeys` across the seam (L-02).
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { IdGenerator } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { DeliveryShareLinks } from "../documents/deliveries/ports";
import { insertShareLink } from "./members";
import { ShareLinkKeys } from "./ports";
import { ShareLinksRepo } from "./repo";
import { deriveToken } from "./token";

export type DeliveryShareLinksDeps = CoreStore | IdGenerator | ShareLinksRepo | ShareLinkKeys;

export const DeliveryShareLinksLive: Layer.Layer<
  DeliveryShareLinks,
  never,
  DeliveryShareLinksDeps
> = Layer.effect(
  DeliveryShareLinks,
  Effect.gen(function* () {
    const buildContext = yield* Effect.context<DeliveryShareLinksDeps>();
    const context = Context.pick(
      CoreStore,
      IdGenerator,
      ShareLinksRepo,
      ShareLinkKeys,
    )(buildContext);
    const run = <A, E>(effect: Effect.Effect<A, E, DeliveryShareLinksDeps>) =>
      Effect.flatMap(Effect.context<never>(), (callSite) =>
        Effect.provideContext(effect, Context.merge(context, callSite)),
      );
    return DeliveryShareLinks.of({
      ensureInitialLink: Effect.fn("DeliveryShareLinks.ensureInitialLink")((caller, doc, at) =>
        run(
          Effect.gen(function* () {
            const shares = yield* ShareLinksRepo;
            if (!(yield* shares.hasHistory(doc.workspaceId, doc.id))) {
              yield* insertShareLink(caller, doc, at);
            }
          }),
        ),
      ),
      activeRef: Effect.fn("DeliveryShareLinks.activeRef")((workspaceId, documentId) =>
        run(
          Effect.gen(function* () {
            const keys = yield* ShareLinkKeys;
            const active = yield* (yield* ShareLinksRepo).activeFor(workspaceId, documentId);
            return active.pipe(
              Option.filter((link) => link.keyVersion === keys.version),
              Option.map((link) => ({ id: link.id, keyVersion: link.keyVersion })),
            );
          }),
        ),
      ),
      resolveUrl: Effect.fn("DeliveryShareLinks.resolveUrl")((ref) =>
        run(
          Effect.gen(function* () {
            const keys = yield* ShareLinkKeys;
            const secret = yield* keys.deliverySecret(ref.keyVersion);
            const token = yield* deriveToken(ref.id, ref.keyVersion, secret);
            return keys.pageUrl(token);
          }),
        ),
      ),
    });
  }),
);
