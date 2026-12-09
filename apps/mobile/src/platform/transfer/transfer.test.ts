import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { bearer } from "@kvitbit/ui-port/api/transport";
import * as Arr from "effect/Array";
import * as Redacted from "effect/Redacted";
import { NativeModules } from "react-native";
import { JS_API_VERSION } from "../../updates/app-version";

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly auth: string | null;
  readonly body: string;
  readonly appVersion: string | null;
}

const missingPath = /\/missing$/;
const seen: Array<Seen> = [];
const written = new Map<string, string>();

// The native adapter's Expo modules cannot load under Bun; the legacy API is stubbed over fetch.
mock.module("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  createUploadTask: () => ({ uploadAsync: () => Promise.resolve(null) }),
  deleteAsync: () => Promise.resolve(),
  // Records the GET as the server would and answers like it, so no global fetch is needed.
  downloadAsync: (
    url: string,
    uri: string,
    options: { headers: { authorization?: string; "X-Kvitbit-App-Version"?: string } },
  ) => {
    const path = new URL(url).pathname;
    const missing = missingPath.test(path);
    seen.push({
      method: "GET",
      path,
      auth: options.headers.authorization ?? null,
      body: "",
      appVersion: options.headers["X-Kvitbit-App-Version"] ?? null,
    });
    written.set(uri, missing ? '{"_tag":"NotFound","entity":"workspace","id":"w"}' : "%PDF");
    return Promise.resolve({
      uri,
      status: missing ? 404 : 200,
      headers: missing ? {} : { "Content-Type": "application/pdf" },
    });
  },
  EncodingType: { Base64: "base64" },
  FileSystemUploadType: { MULTIPART: 1 },
  getInfoAsync: (uri: string) =>
    Promise.resolve({ exists: true, size: written.get(uri)?.length ?? 0 }),
  readAsStringAsync: (uri: string) => Promise.resolve(written.get(uri) ?? ""),
  writeAsStringAsync: (uri: string, content: string) => {
    written.set(uri, content);
    return Promise.resolve();
  },
}));
mock.module("expo-sharing", () => ({ shareAsync: () => Promise.resolve() }));

// The query keeps other files' fake-Transfer mock of "./transfer" off this import.
const nativeSpecifier: string = "./transfer.ts?native";
const native: typeof import("./transfer") = await import(nativeSpecifier);
const web = await import("./transfer.web");

describe("Transfer downloads", () => {
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        seen.push({
          method: req.method,
          path,
          auth: req.headers.get("authorization"),
          body: await req.text(),
          appVersion: req.headers.get("x-kvitbit-app-version"),
        });
        if (missingPath.test(path)) {
          return Response.json(
            { _tag: "NotFound", entity: "workspace", id: "w" },
            { status: 404, headers: { "x-request-id": "req-1" } },
          );
        }
        return new Response("%PDF", { headers: { "content-type": "application/pdf" } });
      },
    });
  });
  afterAll(() => {
    server.stop(true);
  });

  const targets = () => ({
    origin: server.url.origin,
    credentials: bearer(Redacted.make("tok")),
  });
  const preview = {
    path: "/workspaces/w/branding/preview-pdf",
    json: { kind: "invoice", language: "en" },
    filename: "preview.pdf",
  };

  test.each([
    ["native", native.makeTransfer],
    ["web", web.makeTransfer],
  ])("%s POSTs a JSON body and GETs without one", async (_name, make) => {
    seen.length = 0;
    const appInfoModule = "KvitbitAppInfo";
    const initialAppInfo = NativeModules[appInfoModule];
    NativeModules[appInfoModule] = { versionCode: "15" };
    try {
      const transfer = make(targets());
      const posted = await transfer.download(preview);
      const got = await transfer.download({
        path: "/workspaces/w/branding/logo",
        filename: "logo",
      });

      expect(posted._tag).toBe("Ok");
      expect(got._tag).toBe("Ok");
      expect(seen).toEqual([
        {
          method: "POST",
          path: "/api/v1/workspaces/w/branding/preview-pdf",
          auth: "Bearer tok",
          body: '{"kind":"invoice","language":"en"}',
          appVersion: `15/${JS_API_VERSION}`,
        },
        {
          method: "GET",
          path: "/api/v1/workspaces/w/branding/logo",
          auth: "Bearer tok",
          body: "",
          appVersion: `15/${JS_API_VERSION}`,
        },
      ]);
      expect(posted).toMatchObject({
        _tag: "Ok",
        value: { contentType: "application/pdf", size: 4 },
      });
    } finally {
      NativeModules[appInfoModule] = initialAppInfo;
    }
  });

  test.each([
    ["native", native.makeTransfer],
    ["web", web.makeTransfer],
  ])("%s maps a failed POST or GET to the API error", async (_name, make) => {
    const transfer = make(targets());
    const posted = await transfer.download({ ...preview, path: "/missing" });
    const got = await transfer.download({ path: "/missing", filename: "x" });
    expect(posted._tag).toBe("Err");
    expect(got._tag).toBe("Err");
    const tags = Arr.map([posted, got], (r) => (r._tag === "Err" ? r.error._tag : null));
    expect(tags[0]).toBe(tags[1]);
  });
});
