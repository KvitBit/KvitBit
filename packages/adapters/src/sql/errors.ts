import * as Schema from "effect/Schema";

/**
 * No row with this id in this Workspace. A row that exists in another Workspace is reported the
 * same way, so callers cannot probe other tenants (core-ports.md S7).
 */
export class RowNotFound extends Schema.TaggedError<
  RowNotFound,
  { readonly brand: unique symbol }
>()("RowNotFound", {
  table: Schema.Literal("numbering_series"),
  workspaceId: Schema.String,
  id: Schema.String,
}) {}
