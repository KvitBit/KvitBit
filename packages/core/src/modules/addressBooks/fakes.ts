/**
 * Test doubles of the address book's external ports: a remote book whose cards a test controls
 * (`FakeRemoteBook`) and a `SecretBox` that tags plaintext with its AAD. Tests only.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as EffectString from "effect/String";
import type { CardFetch, RemoteCard } from "./ports";
import { AlertSink, RemoteAddressBook, SecretBox, SecretBoxError } from "./ports";

/** Control of the fake remote book: every book serves the same cards. */
export class FakeRemoteBook extends Context.Service<
  FakeRemoteBook,
  {
    readonly put: (card: RemoteCard) => Effect.Effect<void>;
    readonly remove: (uid: string) => Effect.Effect<void>;
  }
>()("@kvitbit/core/modules/addressBooks/fakes/FakeRemoteBook") {}

const fetchFrom = (
  cards: ReadonlyMap<string, RemoteCard>,
  uid: string,
  etag: string | null,
): CardFetch => {
  const card = cards.get(uid);
  if (card === undefined) return { _tag: "Missing" };
  if (etag !== null && card.etag === etag) return { _tag: "NotModified" };
  return { _tag: "Fresh", card };
};

export const FakeRemoteBookLayer: Layer.Layer<RemoteAddressBook | FakeRemoteBook> =
  Layer.effectContext(
    Effect.gen(function* () {
      const cards = yield* Ref.make<ReadonlyMap<string, RemoteCard>>(new Map());
      const remote = RemoteAddressBook.of({
        probe: Effect.fn("RemoteAddressBook.probe")(() => Effect.void),
        list: Effect.fn("RemoteAddressBook.list")(() =>
          Effect.map(Ref.get(cards), (map) => [...map.values()]),
        ),
        fetchCard: Effect.fn("RemoteAddressBook.fetchCard")((_book, ref) =>
          Effect.map(Ref.get(cards), (map) => fetchFrom(map, ref.uid, ref.etag)),
        ),
      });
      const control = FakeRemoteBook.of({
        put: Effect.fn("FakeRemoteBook.put")((card: RemoteCard) =>
          Ref.update(cards, (map) => new Map(map).set(card.uid, card)),
        ),
        remove: Effect.fn("FakeRemoteBook.remove")((uid: string) =>
          Ref.update(cards, (map) => {
            const next = new Map(map);
            next.delete(uid);
            return next;
          }),
        ),
      });
      return Context.make(RemoteAddressBook, remote).pipe(Context.add(FakeRemoteBook, control));
    }),
  );

const prefixOf = (aad: { readonly workspaceId: string; readonly bookId: string }) =>
  `sealed:${aad.workspaceId}|${aad.bookId}:`;

/** Seals as `sealed:<workspaceId>|<bookId>:<plaintext>`; opening checks the AAD. */
export const SecretBoxTest: Layer.Layer<SecretBox> = Layer.succeed(
  SecretBox,
  SecretBox.of({
    seal: Effect.fn("SecretBox.seal")((aad, plaintext) =>
      Effect.succeed(`${prefixOf(aad)}${Redacted.value(plaintext)}`),
    ),
    open: Effect.fn("SecretBox.open")(function* (aad, envelope) {
      const prefix = prefixOf(aad);
      if (!EffectString.startsWith(prefix)(envelope)) {
        return yield* SecretBoxError.make({ reason: "auth_failed" });
      }
      return Redacted.make(EffectString.slice(prefix.length)(envelope));
    }),
  }),
);

/** Drops every alert; tests that assert alerts use the adapters' recording sink. */
export const AlertSinkTest: Layer.Layer<AlertSink> = Layer.succeed(
  AlertSink,
  AlertSink.of({ emit: Effect.fn("AlertSink.emit")(() => Effect.void) }),
);
