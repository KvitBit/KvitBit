export const REST_API_POLICY_PATH = "/docs/api";
export const REST_API_POLICY_TITLE = "REST API versioning and deprecation";

export const restApiPolicy = [
  "The REST API uses a major version in the URL, such as /api/v1. Backward-compatible additions, such as new endpoints and optional fields, can ship within a major version. Clients should tolerate new response fields. Breaking changes, such as removing a field or making an optional input required, ship in a new major version.",
  "During pre-GA, Kvitbit can make a breaking change within a major version with an explicit override and an increase in the minimum supported mobile version. In-place overrides are disabled at general availability.",
  "Kvitbit gives at least 90 days of public notice before retiring a REST endpoint or major version, including during pre-GA. A retirement notice identifies the affected operations, the planned shutdown date, and how to migrate. Deprecated operations remain supported until their scheduled retirement.",
  'Deprecation (RFC 9745) gives the effective deprecation date as @ followed by Unix seconds, for example @1798761600. If retirement is scheduled, Sunset (RFC 8594) gives the planned shutdown time as an HTTP date in GMT. The Link header entry with rel="sunset" points to the retirement notice and migration guidance.',
] as const;
