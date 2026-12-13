import { TaxProfile } from "@kvitbit/domain/contract";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { type DemoRoute, status } from "./router";

const path = "/api/v1/workspaces/:workspaceId/tax-profile";
const isProfile = Schema.is(TaxProfile);

interface StoredProfile {
  readonly profile: TaxProfile | null;
  readonly revision: number;
  readonly updatedAt: string | null;
}

const profiles = new Map<string, StoredProfile>();
const empty: StoredProfile = { profile: null, revision: 0, updatedAt: null };

/** Stores the wire body as sent; the demo transport passes no If-Match header to check. */
const save: DemoRoute["respond"] = ({ body, params }) => {
  if (!isProfile(body)) return status(400, null);
  const workspaceId = params["workspaceId"] ?? "";
  const current = profiles.get(workspaceId) ?? empty;
  const saved = {
    profile: body,
    revision: current.revision + 1,
    updatedAt: DateTime.formatIso(DateTime.nowUnsafe()),
  };
  profiles.set(workspaceId, saved);
  return saved;
};

export const demoTaxProfile = (workspaceId: string) => profiles.get(workspaceId) ?? empty;

export const demoTaxDefaults = (workspaceId: string) => {
  const profile = profiles.get(workspaceId)?.profile;
  if (profile === undefined || profile === null) return {};
  const { officeCode, workplaceCode, subjectType, defaultExpenseMode } = profile;
  return { officeCode, workplaceCode, subjectType, defaultExpenseMode };
};

export const taxProfileRoutes: ReadonlyArray<DemoRoute> = [
  {
    method: "GET",
    path: `${path}/defaults`,
    respond: ({ params }) => demoTaxDefaults(params["workspaceId"] ?? ""),
  },
  {
    method: "GET",
    path,
    respond: ({ params }) => demoTaxProfile(params["workspaceId"] ?? ""),
  },
  { method: "PUT", path, respond: save },
];
