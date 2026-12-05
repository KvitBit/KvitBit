import * as Neon from "@alchemy.run/neon";
import { adopt, Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { protect } from "alchemy/RemovalPolicy";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const projectId = "hidden-hall-00717862";
const mainBranchId = "br-lingering-poetry-bht3oywo";
const productionProject = {
  name: "invoicarr",
  region: "aws-eu-central-1",
  pgVersion: 17,
  defaultBranchName: "main",
} satisfies Neon.ProjectProps;

class UnexpectedNeonProject extends Schema.TaggedError<
  UnexpectedNeonProject,
  { readonly brand: unique symbol }
>()("UnexpectedNeonProject", { message: Schema.String }) {}

type ProductionNeon = Resource<
  "Kvitbit.ProductionNeon",
  { readonly projectId: string },
  {
    readonly projectId: string;
    readonly defaultBranchId: string;
    readonly connectionUri: Redacted.Redacted<string>;
    readonly pooledConnectionUri: Redacted.Redacted<string>;
  }
>;

const ProductionNeon = Resource<ProductionNeon>("Kvitbit.ProductionNeon");

export const productionNeonProvider = ProductionNeon.Provider;

// Persist only the identity and sealed credentials from the Neon lookup.
export const NeonProductionProvider = Provider.effect(
  ProductionNeon,
  Effect.gen(function* () {
    const { lookup } = yield* Neon.Project.Provider;
    const readProject = Effect.fn("Kvitbit.readProductionNeonProject")(function* () {
      const project = yield* lookup?.({ projectId }) ?? Effect.undefined;
      if (
        project === undefined ||
        project.projectId !== projectId ||
        project.projectName !== productionProject.name ||
        project.region !== productionProject.region ||
        project.pgVersion !== productionProject.pgVersion ||
        project.defaultBranchName !== productionProject.defaultBranchName ||
        project.defaultBranchId !== mainBranchId
      ) {
        return yield* UnexpectedNeonProject.make({
          message: `Expected Neon project ${projectId} with the production database configuration`,
        });
      }
      return {
        projectId: project.projectId,
        defaultBranchId: project.defaultBranchId,
        connectionUri: Redacted.make(project.connectionUri),
        pooledConnectionUri: Redacted.make(project.pooledConnectionUri),
      };
    });
    return {
      stables: ["projectId", "defaultBranchId"],
      read: Effect.fn("Kvitbit.readNeonState")(({ output }) =>
        Effect.map(readProject(), (project) =>
          output?.projectId === projectId ? project : Unowned(project),
        ),
      ),
      reconcile: readProject,
      delete: () => Effect.void,
    };
  }),
);

export const declareProductionNeon = ProductionNeon("KvitbitNeon", { projectId }).pipe(
  adopt(),
  protect(),
);
