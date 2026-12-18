import { describe, expect, test } from "bun:test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import {
  buildPreviewRunnerStartupScript,
  loadPreviewStackConfig,
  previewResourceNames,
} from "../src/preview";

const baseEnv = {
  KVITBIT_PREVIEW_ID: "run-12345",
  GCP_PROJECT_NUMBER: "744083479505",
  KVITBIT_PREVIEW_IMAGE_REF: "europe-west3-docker.pkg.dev/kvitbit-preview/kvitbit/server:sha-abc",
  DATABASE_URL: "postgres://user:pass@ep-pooler.example.neon.tech/neondb?sslmode=require",
  RUNNER_DATABASE_URL_UNPOOLED:
    "postgres://user:pass@ep-direct.example.neon.tech/neondb?sslmode=require",
  BETTER_AUTH_SECRET: "test-better-auth-secret-value-0000",
  ALTCHA_HMAC_KEY: "test-altcha-hmac-key-value-00000",
  KVITBIT_SECRETS_KEYS: "k1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  MAILPIT_UI_PASSWORD: "test-mailpit-password",
};

const runLoad = (env: Record<string, string>) =>
  loadPreviewStackConfig.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
    Effect.runPromiseExit,
  );

describe("preview Alchemy stack config", () => {
  test("loads defaults and computes deterministic preview resource names", async () => {
    const exit = await runLoad(baseEnv);
    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      return;
    }

    const config = exit.value;
    expect(config.projectId).toBe("kvitbit-preview");
    expect(config.region).toBe("europe-west3");
    expect(config.zone).toBe("europe-west3-a");
    expect(config.stateBucket).toBe("alchemy-state-kvitbit-preview");
    expect(config.sweepIntervalSeconds).toBe(15);

    const names = previewResourceNames(config);
    expect(names.prefix).toBe("kvitbit-p-run-12345");
    expect(names.blobsBucket).toBe("kvitbit-p-run-12345-blobs");
    expect(names.runnerInstanceName).toBe("kvitbit-p-run-12345-runner");
    expect(names.serverServiceId).toBe("kvitbit-p-run-12345-srv");
    expect(names.serverOrigin).toBe(
      "https://kvitbit-p-run-12345-srv-744083479505.europe-west3.run.app",
    );
    expect(names.runtimeServiceAccount).toBe(
      "kvitbit-preview-runtime@kvitbit-preview.iam.gserviceaccount.com",
    );
    expect(names.networkLink).toBe("projects/kvitbit-preview/global/networks/kvitbit-preview-vpc");
    expect(names.subnetworkLink).toBe(
      "projects/kvitbit-preview/regions/europe-west3/subnetworks/kvitbit-preview-subnet",
    );
  });

  test("keeps the Mailpit UI on loopback and limits SMTP ingress to the preview VPC", async () => {
    const exit = await runLoad(baseEnv);
    if (Exit.isFailure(exit)) {
      throw new Error("Expected valid preview stack config");
    }

    const script = buildPreviewRunnerStartupScript({
      config: exit.value,
      blobsBucket: "preview-blobs",
    });
    expect(script).toContain("MP_UI_BIND_ADDR=127.0.0.1:8025");
    expect(script).not.toContain("--dport 8025");
    expect(script).toContain("-s 10.20.0.0/20 --dport 1025 -j ACCEPT");
    expect(script).toContain("KVITBIT_RUNNER_COUNT=1\n");
  });

  test("honors explicit project, region, bucket, and sweep interval overrides", async () => {
    const exit = await runLoad({
      ...baseEnv,
      GCP_PROJECT_ID: "custom-preview-proj",
      GCP_REGION: "us-central1",
      GCP_ZONE: "us-central1-a",
      ALCHEMY_STATE_BUCKET: "custom-state-bucket",
      KVITBIT_PREVIEW_SWEEP_INTERVAL_SECONDS: "30",
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      return;
    }

    expect(exit.value.projectId).toBe("custom-preview-proj");
    expect(exit.value.region).toBe("us-central1");
    expect(exit.value.zone).toBe("us-central1-a");
    expect(exit.value.stateBucket).toBe("custom-state-bucket");
    expect(exit.value.sweepIntervalSeconds).toBe(30);
  });

  test("wires optional bank mail domain onto the preview worker without leaking the webhook secret", async () => {
    const exit = await runLoad({
      ...baseEnv,
      KVITBIT_BANK_MAIL_DOMAIN: "kvitbit.test",
      KVITBIT_BANK_MAIL_WEBHOOK_SECRET: "bmwh_preview_secret_only_for_server",
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      return;
    }

    expect(exit.value.bankMailDomain).toBe("kvitbit.test");
    expect(exit.value.bankMailWebhookSecret).toBe("bmwh_preview_secret_only_for_server");

    const script = buildPreviewRunnerStartupScript({
      config: exit.value,
      blobsBucket: "preview-blobs",
    });
    expect(script).toContain("KVITBIT_BANK_MAIL_DOMAIN=kvitbit.test\n");
    expect(script).not.toContain("KVITBIT_BANK_MAIL_WEBHOOK_SECRET");
    expect(script).not.toContain("bmwh_preview_secret_only_for_server");
  });

  test("rejects invalid KVITBIT_PREVIEW_ID values", async () => {
    const invalidIds = ["UPPER", "too-long-preview-identifier-value", "-leading-dash", "a"];
    for (const previewId of invalidIds) {
      const exit = await runLoad({ ...baseEnv, KVITBIT_PREVIEW_ID: previewId });
      expect(Exit.isFailure(exit)).toBe(true);
    }
  });
});
