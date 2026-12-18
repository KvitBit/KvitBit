import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bearer } from "@kvitbit/ui-port/api/transport";
import * as Arr from "effect/Array";
import * as Redacted from "effect/Redacted";
import { NativeModules } from "react-native";
import {
  installBlobStoreStandIn,
  installExpoLegacyFileSystemStandIn,
  installExpoSharingStandIn,
} from "../../testing/expo-modules-stand-in";
import { JS_API_VERSION } from "../../updates/app-version";

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly auth: string | null;
  readonly body: string;
  readonly appVersion: string | null;
}

const missingPath = /\/workspaces\/missing\//;
const seen: Array<Seen> = [];
const written = new Map<string, string>();

// The native adapter's Expo modules cannot load under Bun; the legacy API is stubbed over fetch.
installExpoLegacyFileSystemStandIn({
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
});
installExpoSharingStandIn({ shareAsync: () => Promise.resolve() });
installBlobStoreStandIn({
  blobOf: () => Promise.resolve(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])])),
});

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
  ])("%s refuses non-file routes without dispatch", async (_name, make) => {
    const transfer = make(targets());
    for (const path of [
      "/workspaces/w/contacts",
      "/workspaces/w/expenses/e/attachments",
      "/workspaces/w/documents/../contacts/pdf",
    ]) {
      expect((await transfer.download({ path, filename: "x" }))._tag).toBe("Err");
      expect((await transfer.download({ ...preview, path }))._tag).toBe("Err");
    }
    expect(seen).toHaveLength(0);
  });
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
    const posted = await transfer.download({
      ...preview,
      path: "/workspaces/missing/branding/preview-pdf",
    });
    const got = await transfer.download({
      path: "/workspaces/missing/branding/logo",
      filename: "x",
    });
    expect(posted._tag).toBe("Err");
    expect(got._tag).toBe("Err");
    const tags = Arr.map([posted, got], (r) => (r._tag === "Err" ? r.error._tag : null));
    expect(tags[0]).toBe(tags[1]);
  });

  test("web upload attaches req.file.contentType when the stored blob has no MIME type", async () => {
    const sent: Array<FormData> = [];
    const originalXhr = globalThis.XMLHttpRequest;
    class FakeXhr {
      withCredentials = false;
      status = 201;
      responseText = '{"id":"att-1"}';
      upload: { onprogress: ((e: ProgressEvent) => void) | null } = { onprogress: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open = () => undefined;
      setRequestHeader = () => undefined;
      getResponseHeader = () => null;
      send(body: FormData) {
        sent.push(body);
        queueMicrotask(() => this.onload?.());
      }
    }
    const xhrCtor: unknown = FakeXhr;
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal XHR test double
    globalThis.XMLHttpRequest = xhrCtor as typeof XMLHttpRequest;
    try {
      const transfer = web.makeTransfer(targets());
      const uploaded = await transfer.upload({
        path: "/workspaces/w/expenses/e1/attachments",
        file: {
          ref: "idb:user:receipt-1",
          name: "receipt.png",
          contentType: "image/png",
          size: 4,
          sha256: "abc",
        },
      });
      expect(uploaded._tag).toBe("Ok");
      const entry = sent[0]?.get("file");
      if (!(entry instanceof File)) throw new Error("Expected multipart File entry");
      expect(entry.name).toBe("receipt.png");
      expect(entry.type).toBe("image/png");
      expect(entry.size).toBe(4);
    } finally {
      globalThis.XMLHttpRequest = originalXhr;
    }
  });
});
