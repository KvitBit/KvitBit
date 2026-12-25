import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type BrandingView, Hex } from "@kvitbit/api-contract";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { act } from "react";
import { fileUriRef } from "../../platform/transfer";
import {
  fakeTransfer,
  useFakeTransfer as installFakeTransfer,
} from "../../platform/transfer/testing";
import { ApiProvider } from "../../runtime/api-provider-view";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { lookupResponse } from "../../testing/lookups";
import { SignedInTestSession, TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { installPartialUiShim, restoreRealUi, uiShim } from "../../testing/ui-stand-in";
import { WorkspaceProvider } from "../../workspace/workspace-provider";

const WS = WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ac");
const WORKSPACE: WorkspaceSummary = {
  id: WS,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const logoRef = (sha256: string) => ({
  contentType: "image/png",
  bytes: 10,
  sha256,
  updatedAt: "2026-12-01T00:00:00Z",
});

let branding: BrandingView = {
  pdfTemplate: "classic",
  accentColor: Hex.make("#1F5FAF"),
  footerText: "Thank you",
  theme: null,
  resolvedTheme: null,
  logo: logoRef("a1"),
  stamp: logoRef("s1"),
  revision: 2,
};

// The stamp download fails while the logo succeeds, so their states must stay independent.
const transfer = fakeTransfer({
  download: (req) =>
    Str.endsWith("/branding/stamp")(req.path)
      ? { _tag: "Err", error: UiError.offline }
      : {
          _tag: "Ok",
          value: {
            ref: fileUriRef(`file:///cache/${req.filename}`),
            name: req.filename,
            contentType: req.contentType ?? "image/png",
            size: 1,
          },
        },
});

installExpoRouterStandIn();
installFakeTransfer(transfer);

const { BrandingSection } = await import("./branding-section");

describe("BrandingSection saved images and PDF preview", () => {
  const root = clientRoot();
  const save = Promise.withResolvers<void>();
  const slowPreview = Promise.withResolvers<void>();
  const previews: unknown[] = [];
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(() => {
    // Swapped only while this file runs; a load-time mock leaks into other files' screens.
    installPartialUiShim(uiShim);
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (path === `/api/v1/workspaces/${WS}/lookups` && req.method === "GET") {
          return lookupResponse({ branding });
        }
        if (path === `/api/v1/workspaces/${WS}/branding/preview-pdf`) {
          previews.push(await req.json());
          const number = previews.length;
          if (number === 2) await slowPreview.promise;
          return new Response(`sample-${number}`, {
            headers: { "content-type": "application/pdf" },
          });
        }
        if (path === `/api/v1/workspaces/${WS}/branding`) {
          // A save stands in for an upload elsewhere: the response carries a new stamp, no logo.
          if (req.method === "PATCH" || req.method === "PUT") {
            await save.promise;
            branding = { ...branding, logo: null, stamp: logoRef("s2"), revision: 3 };
          }
          return Response.json(branding);
        }
        if (path === "/api/v1/me/preferences") {
          return Response.json({
            locale: "en",
            theme: {
              source: null,
              mode: "system",
              style: "elegant",
              contrast: "standard",
              dynamicColor: true,
            },
            revision: 1,
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
  });
  afterAll(() => {
    server.stop(true);
    restoreRealUi();
  });

  // React Native host components render as raw tags here; testID is not forwarded to the DOM.
  const images = () => root.container().querySelectorAll("image");
  const text = () => root.container().textContent ?? "";
  const button = (label: string) =>
    Option.getOrNull(
      Arr.findFirst(root.container().querySelectorAll("button"), (node) =>
        Str.startsWith(label)(node.textContent),
      ),
    );

  test("reads each saved image, shows failures per image and renders the live PDF inline", async () => {
    await root.render(
      <TestProviders locale="en" overlay={recordedOverlay()}>
        <SignedInTestSession origin={server.url.origin}>
          <ApiProvider token="tok" origin={server.url.origin}>
            <WorkspaceProvider
              workspace={WORKSPACE}
              workspaces={[WORKSPACE]}
              reload={() => undefined}
            >
              <BrandingSection />
            </WorkspaceProvider>
          </ApiProvider>
        </SignedInTestSession>
      </TestProviders>,
    );

    await waitForRender({
      check: () => images().length === 1 && Str.includes("You are offline.")(text()),
      attempts: 200,
      label: "logo image and stamp failure",
    });
    expect(Arr.map(transfer.downloads, (d) => d.path)).toEqual([
      `/workspaces/${WS}/branding/logo`,
      `/workspaces/${WS}/branding/stamp`,
    ]);
    expect(images()[0]?.getAttribute("accessibilitylabel")).toBe("Logo");
    expect(Str.split("You are offline.")(text())).toHaveLength(2);

    const page = () => root.container().querySelector("pdf-page");
    await waitForRender({ check: () => page() !== null, attempts: 200, label: "inline PDF" });
    expect(button("Preview")).toBeNull();
    expect(transfer.opened).toHaveLength(0);
    expect(previews).toEqual([
      {
        branding: { pdfTemplate: "classic", accentColor: "#1F5FAF", footerText: "Thank you" },
        kind: "invoice",
        language: "en",
      },
    ]);
    const original = page();
    expect(original?.getAttribute("pdf")).toBe(btoa("sample-1"));

    // Retrying a failed image re-reads only that image.
    transfer.downloads.length = 0;
    await act(() => button("Try again")?.click());
    await waitForRender({
      check: () => transfer.downloads.length === 1,
      attempts: 200,
      label: "stamp retry",
    });
    expect(transfer.downloads[0]?.path).toBe(`/workspaces/${WS}/branding/stamp`);

    // Saved branding with a removed logo and a new stamp empties one slot and refetches the other.
    transfer.downloads.length = 0;
    transfer.opened.length = 0;
    expect(button("Save changes")).toBeNull();
    await act(() => button("Modern")?.click());
    await waitForRender({
      check: () => previews.length === 2,
      attempts: 200,
      label: "draft before save",
    });
    expect(previews[1]).toMatchObject({ branding: { pdfTemplate: "modern_minimal" } });
    expect(page()?.getAttribute("pdf")).toBe(btoa("sample-1"));
    expect(text()).not.toContain("Saving");
    save.resolve();
    await waitForRender({
      check: () => images().length === 0 && transfer.downloads.length === 1,
      attempts: 200,
      label: "saved branding refresh",
    });
    expect(transfer.downloads[0]?.filename).toContain("s2");
    await waitForRender({
      check: () =>
        previews.length === 3 && page()?.getAttribute("pdf") === btoa(`sample-${previews.length}`),
      attempts: 200,
    });
    await act(async () => {
      slowPreview.resolve();
      await Bun.sleep(50);
    });
    expect(page()?.getAttribute("pdf")).toBe(btoa("sample-3"));
    expect(page()).toBe(original);
    expect(previews.at(-1)).toMatchObject({ branding: { pdfTemplate: "modern_minimal" } });
    expect(text()).not.toContain("Saved");
    expect(text()).not.toContain("Saving");
  });
});
