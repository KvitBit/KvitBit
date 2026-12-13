/** The `TaxProfiles` layer: the operations of ./live.ts bound to their services. */
import { TaxProfiles } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { orUnavailable } from "../../shared/errors";
import { IdGenerator } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { WorkspacesRepo } from "../workspaces/repo";
import { defaults, get, type Services, save } from "./live";
import { TaxProfilesRepo } from "./repo";

export const makeTaxProfiles = Effect.gen(function* () {
  const store = yield* CoreStore;
  const ids = yield* IdGenerator;
  const repo = yield* TaxProfilesRepo;
  const workspaces = yield* WorkspacesRepo;
  const context = Context.make(CoreStore, store).pipe(
    Context.add(IdGenerator, ids),
    Context.add(TaxProfilesRepo, repo),
    Context.add(WorkspacesRepo, workspaces),
  );
  const run = <A, E>(effect: Effect.Effect<A, E, Services>) =>
    effect.pipe(Effect.provide(context), orUnavailable);
  return TaxProfiles.of({
    defaults: Effect.fn("TaxProfiles.defaults")((caller) => run(defaults(caller))),
    get: Effect.fn("TaxProfiles.get")((caller) => run(get(caller))),
    save: Effect.fn("TaxProfiles.save")((caller, profile, expectedRevision) =>
      run(save(caller, profile, expectedRevision)),
    ),
  });
});

export const TaxProfilesLive: Layer.Layer<TaxProfiles, never, Services> = Layer.effect(
  TaxProfiles,
  makeTaxProfiles,
);
