import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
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
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { lookupResponse } from "../../testing/lookups";
import { SignedInTestSession, TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { uiShim } from "../documents/test-ui-shim";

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

mock.module("expo-router", () => expoRouterStandIn());
installFakeTransfer(transfer);
const realUi = { ...(await import("../../ui")) };

const { BrandingSection } = await import("./branding-section");

describe("BrandingSection saved images and PDF preview", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(() => {
    // Swapped only while this file runs; a load-time mock leaks into other files' screens.
    mock.module("../../ui", () => ({ ...realUi, ...uiShim }));
    server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        if (path === `/api/v1/workspaces/${WS}/lookups` && req.method === "GET") {
          return lookupResponse({ branding });
        }
        if (path === `/api/v1/workspaces/${WS}/branding`) {
          // A save stands in for an upload elsewhere: the response carries a new stamp, no logo.
          if (req.method === "PATCH" || req.method === "PUT") {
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
    mock.module("../../ui", () => realUi);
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

  test("reads each saved image, shows failures per image and opens the saved-branding PDF", async () => {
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

    await waitForRender({
      check: () => button("Preview")?.disabled === false,
      attempts: 200,
      label: "preview button",
    });
    await act(() => button("Preview")?.click());
    await waitForRender({
      check: () => transfer.opened.length === 1,
      attempts: 200,
      label: "pdf opened",
    });
    const preview = Arr.findFirst(transfer.downloads, (d) => d.json !== undefined);
    expect(Option.map(preview, (d) => [d.path, d.json])).toEqual(
      Option.some([
        `/workspaces/${WS}/branding/preview-pdf`,
        {
          branding: { pdfTemplate: "classic", accentColor: "#1F5FAF", footerText: "Thank you" },
          kind: "invoice",
          language: "en",
        },
      ]),
    );
    expect(transfer.opened[0]?.contentType).toBe("application/pdf");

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
      check: () => images().length === 0 && transfer.downloads.length === 1,
      attempts: 200,
      label: "saved branding refresh",
    });
    expect(transfer.downloads[0]?.filename).toContain("s2");
    await act(() => button("Preview")?.click());
    await waitForRender({ check: () => transfer.opened.length === 1, attempts: 200 });
    expect(transfer.downloads[1]?.filename).toBe("branding-preview-3-en.pdf");
  });
});
