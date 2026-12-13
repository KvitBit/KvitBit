/** The `AddressBooks` layer: the operations of ./live.ts bound to their services. */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { orUnavailable } from "../../shared/errors";
import { IdGenerator } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { ContactsRepo } from "../contacts/repo";
import { Alerts } from "../notifications/emit";
import { RecurringRepo } from "../recurring/repo";
import { RecurringWakeups } from "../recurring/wakeups";
import { AddressBookHealthRepo } from "./healthRepo";
import { AddressBookProbeJobs } from "./jobs";
import type { Services } from "./live";
import {
  adopt,
  browse,
  create,
  get,
  getBackend,
  list,
  refresh,
  remove,
  setBackend,
  update,
} from "./live";
import { RemoteAddressBook, SecretBox } from "./ports";
import { AddressBookAnchors } from "./probe";
import { AddressBooksRepo, ContactsBackendRepo } from "./repo";
import { AddressBooks } from "./service";

export const makeAddressBooks = Effect.gen(function* () {
  const store = yield* CoreStore;
  const ids = yield* IdGenerator;
  const contacts = yield* ContactsRepo;
  const books = yield* AddressBooksRepo;
  const backend = yield* ContactsBackendRepo;
  const remote = yield* RemoteAddressBook;
  const box = yield* SecretBox;
  const health = yield* AddressBookHealthRepo;
  const anchors = yield* AddressBookAnchors;
  const probeJobs = yield* AddressBookProbeJobs;
  const alerts = yield* Alerts;
  const recurring = yield* RecurringRepo;
  const wakeups = yield* RecurringWakeups;
  const context = Context.make(CoreStore, store).pipe(
    Context.add(IdGenerator, ids),
    Context.add(ContactsRepo, contacts),
    Context.add(AddressBooksRepo, books),
    Context.add(ContactsBackendRepo, backend),
    Context.add(RemoteAddressBook, remote),
    Context.add(SecretBox, box),
    Context.add(AddressBookHealthRepo, health),
    Context.add(AddressBookAnchors, anchors),
    Context.add(AddressBookProbeJobs, probeJobs),
    Context.add(Alerts, alerts),
    Context.add(RecurringRepo, recurring),
    Context.add(RecurringWakeups, wakeups),
  );
  const run = <A, E>(effect: Effect.Effect<A, E, Services>) =>
    effect.pipe(Effect.provide(context), orUnavailable);
  return AddressBooks.of({
    list: Effect.fn("AddressBooks.list")((caller) => run(list(caller))),
    get: Effect.fn("AddressBooks.get")((caller, id) => run(get(caller, id))),
    create: Effect.fn("AddressBooks.create")((caller, input, opts) =>
      run(create(caller, input, opts)),
    ),
    update: Effect.fn("AddressBooks.update")((caller, id, input) => run(update(caller, id, input))),
    remove: Effect.fn("AddressBooks.remove")((caller, id, expectedRevision) =>
      run(remove(caller, id, expectedRevision)),
    ),
    getBackend: Effect.fn("AddressBooks.getBackend")((caller) => run(getBackend(caller))),
    setBackend: Effect.fn("AddressBooks.setBackend")((caller, setting) =>
      run(setBackend(caller, setting)),
    ),
    browse: Effect.fn("AddressBooks.browse")((caller, bookId, q) => run(browse(caller, bookId, q))),
    adopt: Effect.fn("AddressBooks.adopt")((caller, bookId, input, opts) =>
      run(adopt(caller, bookId, input, opts)),
    ),
    refresh: Effect.fn("AddressBooks.refresh")((caller, contactId) =>
      run(refresh(caller, contactId)),
    ),
  });
});

export const AddressBooksLive: Layer.Layer<AddressBooks, never, Services> = Layer.effect(
  AddressBooks,
  makeAddressBooks,
);
