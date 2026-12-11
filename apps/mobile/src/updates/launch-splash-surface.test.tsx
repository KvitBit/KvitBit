import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { clientRoot } from "../testing/client-root";
import { TestProviders } from "../testing/providers";
import { LaunchSplashSurface } from "./launch-splash-surface";

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;
const root = clientRoot();

describe("LaunchSplashSurface", () => {
  test("keeps the same MarkLoader SVG mounted across loader → required(error) → loader transitions", async () => {
    await root.render(within(<LaunchSplashSurface mode="loader" />));
    const loaderSvg = root.container().querySelector("svg");
    expect(loaderSvg).not.toBeNull();
    expect(root.container().textContent).toContain("Updating…");

    await root.render(
      within(
        <LaunchSplashSurface
          mode="required"
          activity={{ kind: "error" }}
          onAccept={() => undefined}
          onFallback={() => undefined}
        />,
      ),
    );
    const errorSvg = root.container().querySelector("svg");
    expect(errorSvg).toBe(loaderSvg);
    expect(root.container().textContent).toContain("Update Kvitbit to continue.");
    expect(root.container().textContent).toContain("The update failed.");

    await root.render(within(<LaunchSplashSurface mode="loader" />));
    const retrySvg = root.container().querySelector("svg");
    expect(retrySvg).toBe(loaderSvg);
    expect(root.container().textContent).toContain("Updating…");

    await root.render(null);
  });

  test("renders only the static mark in splash mode without updating or required copy", async () => {
    await root.render(within(<LaunchSplashSurface mode="splash" />));
    expect(root.container().querySelector("svg")).not.toBeNull();
    expect(root.container().textContent).toBe("");
    await root.render(null);
  });
});
