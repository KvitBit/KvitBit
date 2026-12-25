import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const pathSegment = (segment: PropertyKey | { readonly key: PropertyKey }): string =>
  String(Predicate.isObjectOrArray(segment) ? segment.key : segment);

/**
 * Extracts only the failing dotted field paths from a SchemaError. Safe to log when the decoded
 * payload may contain secrets (API keys, credentials) that raw issue messages could quote.
 */
export const schemaIssuePaths = (error: Schema.SchemaError): ReadonlyArray<string> =>
  Arr.map(formatIssues(error.issue).issues, (issue) =>
    Arr.join(Arr.map(issue.path ?? [], pathSegment), "."),
  );
