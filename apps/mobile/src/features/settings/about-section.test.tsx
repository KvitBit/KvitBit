import { describe, expect, mock, spyOn, test } from "bun:test";
import * as DateTime from "effect/DateTime";
import * as Str from "effect/String";
import { passkeyBridge } from "../../platform/passkeys/passkey-bridge";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";

mock.module("expo-router", () => expoRouterStandIn());

const { I18nProvider } = await import("../../i18n/i18n-provider");
const { allText, hostTree } = await import("../../testing/element-tree");
const { ThemeProvider } = await import("../../theme/theme-provider");
const { collectAppAboutInfo } = await import("./about-info");
const { AboutSection } = await import("./about-section");

describe("collectAppAboutInfo", () => {
  test("collects Android native build, installer, and OTA update metadata", () => {
    const info = collectAppAboutInfo({
      platformOs: "android",
      platformVersion: 35,
      expoConfig: {
        name: "Kvitbit",
        version: "0.1.11",
        android: { package: "com.kvitbit.app", versionCode: 1011 },
      },
      androidAppInfo: {
        versionCode: "1011",
        installingPackageName: "dev.imranr.obtainium.fdroid",
      },
      updates: {
        isEnabled: true,
        isEmbeddedLaunch: false,
        runtimeVersion: "fp-abc123",
        updateId: "upd-42",
        createdAt: DateTime.toDateUtc(DateTime.makeUnsafe("2026-12-08T21:30:00.000Z")),
      },
      origin: "https://kvitbit.com",
      isDev: false,
    });

    expect(info).toEqual({
      appName: "Kvitbit",
      version: "0.1.11",
      buildNumber: "1011",
      platform: "Android (API 35)",
      packageId: "com.kvitbit.app",
      runtimeVersion: "fp-abc123",
      updateKind: "ota",
      updateId: "upd-42",
      updateCreatedAt: "2026-12-08T21:30:00.000Z",
      installer: "dev.imranr.obtainium.fdroid",
      apiOrigin: "https://kvitbit.com",
      environment: "production",
    });
  });

  test("distinguishes Web PWA from regular Web browser", () => {
    const pwa = collectAppAboutInfo({
      platformOs: "web",
      isStandaloneWeb: () => true,
      expoConfig: { name: "Kvitbit", version: "0.1.11" },
      updates: { isEnabled: false },
      origin: "https://kvitbit.com",
      isDev: false,
    });
    const browser = collectAppAboutInfo({
      platformOs: "web",
      isStandaloneWeb: () => false,
      expoConfig: { name: "Kvitbit", version: "0.1.11" },
      updates: { isEnabled: false },
      origin: "https://kvitbit.com",
      isDev: true,
    });

    expect(pwa.platform).toBe("Web (PWA)");
    expect(pwa.updateKind).toBe("web");
    expect(pwa.environment).toBe("production");
    expect(browser.platform).toBe("Web");
    expect(browser.environment).toBe("development");
  });
});

describe("AboutSection", () => {
  const root = clientRoot();

  test("hybrid WebAuthn support offers another device", async () => {
    const availability = spyOn(passkeyBridge, "availability").mockResolvedValue("hybrid_only");
    try {
      await root.render(
        <TestProviders>
          <AboutSection />
        </TestProviders>,
      );
      await waitForRender({
        check: () => Str.includes("Via another device")(root.container().textContent),
        attempts: 20,
      });
      expect(root.container().textContent).not.toContain("Unavailable");
    } finally {
      availability.mockRestore();
    }
  });

  test("local web hides Expo runtime and OTA metadata", () => {
    const info = collectAppAboutInfo({
      platformOs: "web",
      origin: "http://localhost:8080",
      isDev: false,
      updates: { isEnabled: true, isEmbeddedLaunch: false, runtimeVersion: "", updateId: "native" },
    });
    const text = allText(
      hostTree(
        <ThemeProvider>
          <I18nProvider initialLocale="en">
            <AboutSection info={info} />
          </I18nProvider>
        </ThemeProvider>,
      ),
    );
    expect(text).toContain("Development");
    expect(text).toContain("Web / PWA");
    expect(text).not.toContain("Runtime version");
    expect(text).not.toContain("Over-the-air");
  });

  test("renders app, build, platform, installer, and OTA update rows", () => {
    const tree = hostTree(
      <ThemeProvider>
        <I18nProvider initialLocale="en">
          <AboutSection
            info={{
              appName: "Kvitbit",
              version: "0.1.11",
              buildNumber: "1011",
              platform: "Android (API 35)",
              packageId: "com.kvitbit.app",
              runtimeVersion: "fp-abc123",
              updateKind: "ota",
              updateId: "upd-42",
              updateCreatedAt: "2026-12-08T21:30:00.000Z",
              installer: "dev.imranr.obtainium.fdroid",
              apiOrigin: "https://kvitbit.com",
              environment: "production",
            }}
          />
        </I18nProvider>
      </ThemeProvider>,
    );
    const text = allText(tree);
    expect(text).toContain("About");
    expect(text).toContain("0.1.11 (1011)");
    expect(text).toContain("Android (API 35)");
    expect(text).toContain("com.kvitbit.app");
    expect(text).toContain("dev.imranr.obtainium.fdroid");
    expect(text).toContain("fp-abc123");
    expect(text).toContain("Over-the-air · upd-42");
    expect(text).toContain("https://kvitbit.com");
  });
});
