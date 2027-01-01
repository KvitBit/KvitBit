/** `AddressBookAnchors` over the contacts repo and the stored, sealed book credentials. */
import type { WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ContactsRepo } from "../contacts/repo";
import type { AddressBookHealthRow } from "./healthRepo";
import { SecretBox, SecretBoxError } from "./ports";
import { AddressBookAnchors } from "./probe";
import { connectionOf } from "./remote";

export const AddressBookAnchorsLive: Layer.Layer<
  AddressBookAnchors,
  never,
  ContactsRepo | SecretBox
> = Layer.effect(
  AddressBookAnchors,
  Effect.gen(function* () {
    const contacts = yield* ContactsRepo;
    const box = yield* SecretBox;
    return AddressBookAnchors.of({
      contactsOnBook: Effect.fn("AddressBookAnchors.contactsOnBook")(
        (workspaceId: WorkspaceId, bookId: string) => contacts.anchorsOnBook(workspaceId, bookId),
      ),
      // A credential that does not open or decode is a sealed-credential fault, not an outage.
      connect: Effect.fn("AddressBookAnchors.connect")((row: AddressBookHealthRow) =>
        connectionOf(
          { workspaceId: row.workspaceId, id: row.bookId, ...row.connection },
          "workflow",
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Address book credential did not open or decode", error).pipe(
              Effect.andThen(Effect.fail(SecretBoxError.make({ reason: "malformed" }))),
            ),
          ),
          Effect.provideService(SecretBox, box),
        ),
      ),
    });
  }),
);
