import { describe, expect, test } from "bun:test";

import { href } from "../../src/app/routing";
import { anonymous, renderPath, signedIn, WS } from "../support";

const TRIGGER_TAG = /<button[^>]*data-testid="palette-trigger"[^>]*>/;
const LOOK = /data-look="([a-z]+)"/;
const DIALOG_TAG = /<dialog[^>]*>/;
const SWITCHER_TAG = /<[^>]*data-testid="workspace-switcher"[^>]*>/;

const triggerLook = (html: string): string | null => {
  const match = TRIGGER_TAG.exec(html);
  if (match === null) return null;
  return LOOK.exec(match[0])?.[1] ?? "";
};

const dialogTag = (html: string): string => DIALOG_TAG.exec(html)?.[0] ?? "";

describe("site-wide palette rendering (SSR)", () => {
  const cases = [
    { name: "public page", path: "/", session: anonymous, look: "subtle" },
    { name: "auth page", path: "/sign-in", session: anonymous, look: "subtle" },
    { name: "account page", path: "/account/profile", session: signedIn, look: "compact" },
    {
      name: "workspace page",
      path: href({ _tag: "Dashboard", ws: WS }),
      session: signedIn,
      look: "compact",
    },
    { name: "share link", path: "/i/demo-unpaid-czk", session: anonymous, look: null },
  ] as const;

  for (const { name, path, session, look } of cases) {
    test(`${name}: trigger ${look ?? "hidden (keyboard only)"}, closed native dialog`, async () => {
      const { html } = await renderPath(path, { locale: "en", session });
      expect(triggerLook(html)).toBe(look);
      const dialog = dialogTag(html);
      expect(dialog).toContain('class="kb-palette"');
      expect(dialog).toContain('closedby="any"');
      expect(dialog).toContain('aria-labelledby="kb-palette-title"');
      // A modal renders closed on the server; no redundant dialog ARIA.
      expect(dialog).not.toContain(" open");
      expect(dialog).not.toContain('role="dialog"');
      expect(dialog).not.toContain("aria-modal");
    });
  }

  test("the trigger names the shortcut and the workspace switcher no longer claims it", async () => {
    const { html } = await renderPath(href({ _tag: "Dashboard", ws: WS }), {
      locale: "en",
      session: signedIn,
    });
    const trigger = TRIGGER_TAG.exec(html)?.[0] ?? "";
    expect(trigger).toContain('aria-keyshortcuts="Control+K"');
    const switcher = SWITCHER_TAG.exec(html)?.[0] ?? "";
    expect(switcher).not.toContain("aria-keyshortcuts");
  });
});
