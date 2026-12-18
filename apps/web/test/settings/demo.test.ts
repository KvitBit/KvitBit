import { describe, expect, it as test } from "bun:test";
import {
  AccountPreferences,
  AddressBookView,
  ApiKeyCreated,
  BrandingView,
  ConnectedAppView,
} from "@kvitbit/api-contract";
import { NumberingSeriesView, RegistryResult, WorkspaceView } from "@kvitbit/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import { createDemoRoutes, createDemoStore } from "../../src/demo";
import { match } from "../../src/demo/router";
import { DEMO_WORKSPACE } from "../../src/demo/shell";

const routes = createDemoRoutes(createDemoStore());

const callDemo = (method: string, path: string, body: Schema.Json = null) => {
  const found = match(routes, method, path);
  if (found === undefined) throw new Error(`No route for ${method} ${path}`);
  return found.route.respond({
    method,
    path,
    params: found.params,
    query: new URLSearchParams(),
    body,
  });
};

describe("Settings & Account demo routes", () => {
  const ws = DEMO_WORKSPACE.id;

  test("manages demo address books without retaining credential values", () => {
    const path = `/api/v1/workspaces/${ws}/address-books`;
    const created = Effect.runSync(
      Schema.decodeUnknownEffect(Schema.Struct({ status: Schema.Int, body: AddressBookView }))(
        callDemo("POST", path, {
          name: "Directory",
          kind: "carddav",
          url: "https://example.test/dav",
          credentials: { username: "demo", password: "fixture" },
        }),
      ),
    );
    const detail = `${path}/${created.body.id}`;
    expect(created.status).toBe(201);
    expect(callDemo("GET", path)).toContainEqual(created.body);
    expect(callDemo("GET", detail)).toEqual(created.body);
    const otherWorkspace = "/api/v1/workspaces/other-workspace/address-books";
    const foreignDetail = `${otherWorkspace}/${created.body.id}`;
    expect(callDemo("GET", otherWorkspace)).toEqual([]);
    expect(callDemo("GET", foreignDetail)).toMatchObject({ status: 404 });
    expect(callDemo("GET", `${foreignDetail}/cards`)).toMatchObject({ status: 404 });
    expect(callDemo("PUT", foreignDetail, { name: "Foreign rename" })).toMatchObject({
      status: 404,
    });
    expect(callDemo("DELETE", foreignDetail)).toMatchObject({ status: 404 });
    expect(callDemo("GET", detail)).toEqual(created.body);
    expect(created.body.hasCredentials).toBe(true);
    expect(callDemo("PUT", detail, { name: "Renamed" })).toMatchObject({ hasCredentials: true });
    expect(callDemo("PUT", detail, { url: "https://example.test/new" })).toMatchObject({
      hasCredentials: false,
    });
    expect(callDemo("GET", `${detail}/cards`)).toEqual({ items: [], nextCursor: null });
    expect(callDemo("DELETE", detail)).toBeUndefined();
    expect(callDemo("GET", detail)).toMatchObject({ status: 404 });
  });

  test("serves workspace detail, ARES lookup, branding, numbering series, and connected apps", () => {
    const detail = Effect.runSync(
      Schema.decodeUnknownEffect(WorkspaceView)(callDemo("GET", `/api/v1/workspaces/${ws}`)),
    );
    expect(detail.slug).toBe(DEMO_WORKSPACE.slug);

    const ares = callDemo("GET", "/api/v1/registry/companies/27082440");
    const decodedAres = Effect.runSync(Schema.decodeUnknownEffect(RegistryResult)(ares));
    expect(decodedAres.ico).toBe("27082440");

    const branding = callDemo("GET", `/api/v1/workspaces/${ws}/branding`);
    const decodedBranding = Effect.runSync(Schema.decodeUnknownEffect(BrandingView)(branding));
    expect(decodedBranding.pdfTemplate).toBe("classic");

    const series = callDemo("GET", `/api/v1/workspaces/${ws}/numbering-series`);
    const decodedSeries = Effect.runSync(
      Schema.decodeUnknownEffect(Schema.Array(NumberingSeriesView))(series),
    );
    expect(decodedSeries.length).toBeGreaterThanOrEqual(4);

    const apps = callDemo("GET", `/api/v1/workspaces/${ws}/connected-apps`);
    const decodedApps = Effect.runSync(
      Schema.decodeUnknownEffect(Schema.Array(ConnectedAppView))(apps),
    );
    expect(decodedApps.length).toBeGreaterThanOrEqual(1);
  });

  test("creates an API key with a valid one-time kvb_ token and serves account preferences", () => {
    const response = Schema.Struct({ status: Schema.Int, body: ApiKeyCreated });
    const createdResp = Effect.runSync(
      Schema.decodeUnknownEffect(response)(
        callDemo("POST", `/api/v1/workspaces/${ws}/api-keys`, {
          name: "Test Key",
          access: "custom",
          scopes: ["documents:read", "documents:write"],
        }),
      ),
    );
    expect(createdResp.status).toBe(201);
    const decoded = createdResp.body;
    expect(Str.startsWith("kvb_")(decoded.secret)).toBe(true);
    expect(decoded.key.scopes).toContain("documents:write");

    const prefs = callDemo("GET", "/api/v1/me/preferences");
    const decodedPrefs = Effect.runSync(Schema.decodeUnknownEffect(AccountPreferences)(prefs));
    expect(decodedPrefs.theme.style).toBe("elegant");
  });
});
