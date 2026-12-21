import { TaxProfile } from "@kvitbit/domain/contract";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { type DemoRoute, status } from "./router";
import type { DemoStore, StoredTaxProfile } from "./store";

const path = "/api/v1/workspaces/:workspaceId/tax-profile";
const isProfile = Schema.is(TaxProfile);

const empty: StoredTaxProfile = { profile: null, revision: 0, updatedAt: null };

/** Stores the wire body as sent; the demo transport passes no If-Match header to check. */
const saveProfile =
  (store: DemoStore): DemoRoute["respond"] =>
  ({ body, params }) => {
    if (!isProfile(body)) return status(400, null);
    const workspaceId = params["workspaceId"] ?? "";
    const current = store.taxProfiles.get(workspaceId) ?? empty;
    const saved: StoredTaxProfile = {
      profile: body,
      revision: current.revision + 1,
      updatedAt: DateTime.formatIso(DateTime.nowUnsafe()),
    };
    store.taxProfiles.set(workspaceId, saved);
    return saved;
  };

export const demoTaxProfile = ({
  store,
  workspaceId,
}: {
  readonly store: DemoStore;
  readonly workspaceId: string;
}) => store.taxProfiles.get(workspaceId) ?? empty;

export const demoTaxDefaults = ({
  store,
  workspaceId,
}: {
  readonly store: DemoStore;
  readonly workspaceId: string;
}) => {
  const profile = store.taxProfiles.get(workspaceId)?.profile;
  if (profile === undefined || profile === null) return {};
  const { officeCode, workplaceCode, subjectType, defaultExpenseMode } = profile;
  return { officeCode, workplaceCode, subjectType, defaultExpenseMode };
};

export const createTaxProfileRoutes = (store: DemoStore): ReadonlyArray<DemoRoute> => [
  {
    method: "GET",
    path: `${path}/defaults`,
    respond: ({ params }) => demoTaxDefaults({ store, workspaceId: params["workspaceId"] ?? "" }),
  },
  {
    method: "GET",
    path,
    respond: ({ params }) => demoTaxProfile({ store, workspaceId: params["workspaceId"] ?? "" }),
  },
  { method: "PUT", path, respond: saveProfile(store) },
];
