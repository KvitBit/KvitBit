import type { APIResponse } from "@playwright/test";
import * as Schema from "effect/Schema";

export const decodeJson = async <A>(
  res: APIResponse | Response,
  schema: Schema.Codec<A, unknown>,
): Promise<A> => Schema.decodeUnknownSync(schema)(await res.json());

export const IdSchema = Schema.Struct({ id: Schema.String });
export const IdRevisionSchema = Schema.Struct({ id: Schema.String, revision: Schema.Number });
export const RevisionSchema = Schema.Struct({ revision: Schema.Number });
export const IdNumberSchema = Schema.Struct({ id: Schema.String, number: Schema.String });
export const IdNumberTotalSchema = Schema.Struct({
  id: Schema.String,
  number: Schema.String,
  totals: Schema.Struct({ gross: Schema.Struct({ amount: Schema.String }) }),
});
export const IdNameSchema = Schema.Struct({ id: Schema.String, name: Schema.String });
export const WorkspaceSummarySchema = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
});
export const ShareLinkSchema = Schema.Struct({ url: Schema.String });
export const ApiKeyCreatedSchema = Schema.Struct({ key: IdSchema, secret: Schema.String });
export const MemberListSchema = Schema.Array(
  Schema.Struct({ userId: Schema.String, email: Schema.String, role: Schema.String }),
);
export const ItemsListSchema = Schema.Struct({
  items: Schema.optional(Schema.Array(IdSchema)),
});
export const UnknownArraySchema = Schema.Array(Schema.Unknown);
export const UnknownPageSchema = Schema.Struct({ items: UnknownArraySchema });
export const CompanyLookupSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  ico: Schema.optional(Schema.String),
});
export const RunContextSchema = Schema.Struct({
  runId: Schema.String,
  startedAt: Schema.String,
  selectedFlows: Schema.Array(Schema.String),
  mailpitVersion: Schema.String,
});
