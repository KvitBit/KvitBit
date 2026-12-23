import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import type * as Schema from "effect/Schema";
import { authedEnv, files, id, jsonText, runCli, WORKSPACE } from "./harness";

const base = `https://kvitbit.com/api/v1/workspaces/${WORKSPACE}/webhooks`;
const ok = (body: Schema.Json) => ({ status: 200, body });
const noContent = { status: 204 };

const webhook = {
  id: id(40),
  name: "Billing events",
  url: "https://hooks.example.com/kvitbit",
  topics: ["document.issued", "document.paid"],
  enabled: true,
  previousSecretExpiresAt: null,
  lastDeliveredAt: "2026-12-18T00:00:00.000Z",
  lastError: null,
  createdAt: "2026-12-01T10:00:00.000Z",
};

const disabledWebhook = {
  ...webhook,
  id: id(41),
  name: "Paused hook",
  enabled: false,
  lastDeliveredAt: null,
  lastError: "HTTP 500",
};

const delivery = {
  id: id(50),
  eventId: "evt_0192f0c4",
  topic: "document.issued",
  status: "delivered",
  httpStatus: 200,
  attempt: 1,
  durationMs: 142,
  error: null,
  redeliveredFromId: null,
  deliveredAt: "2026-12-18T00:10:00.000Z",
  createdAt: "2026-12-18T00:09:59.000Z",
};

const failedDelivery = {
  ...delivery,
  id: id(51),
  status: "failed",
  httpStatus: null,
  attempt: 3,
  durationMs: null,
  error: "connect ETIMEDOUT",
  deliveredAt: null,
};

describe("webhooks", () => {
  test("list prints one row per webhook in text mode, empty message, and full JSON", async () => {
    const text = await runCli(["webhooks", "list"], {
      env: authedEnv,
      replies: [ok({ webhooks: [webhook, disabledWebhook] })],
    });
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("GET");
    expect(text.requests[0]?.url.href).toBe(base);
    expect(text.stdout).toBe(
      `${webhook.id}  Billing events  enabled  https://hooks.example.com/kvitbit\n${disabledWebhook.id}  Paused hook  disabled  https://hooks.example.com/kvitbit`,
    );

    const empty = await runCli(["webhooks", "list"], {
      env: authedEnv,
      replies: [ok({ webhooks: [] })],
    });
    expect(empty.code).toBe(0);
    expect(empty.stdout).toBe("No webhooks.");

    const json = await runCli(["webhooks", "list", "--json"], {
      env: authedEnv,
      replies: [ok({ webhooks: [webhook] })],
    });
    expect(json.code).toBe(0);
    expect(json.json).toEqual({ webhooks: [webhook] });
  });

  test("create builds payload from flags and prints one-time secret in text and JSON", async () => {
    const secret = "whsec_live_one_time_secret_value";
    const text = await runCli(
      [
        "webhooks",
        "create",
        "--name",
        "Billing events",
        "--url",
        "https://hooks.example.com/kvitbit",
        "--topics",
        "document.issued, document.paid",
      ],
      { env: authedEnv, replies: [ok({ webhook, secret })] },
    );
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("POST");
    expect(text.requests[0]?.url.href).toBe(base);
    expect(text.requests[0]?.body).toEqual({
      name: "Billing events",
      url: "https://hooks.example.com/kvitbit",
      topics: ["document.issued", "document.paid"],
    });
    expect(text.stdout).toContain(`secret:  ${secret}`);
    expect(text.stdout).toContain("Save this signing secret now; it will not be shown again.");

    const json = await runCli(
      [
        "webhooks",
        "create",
        "--name",
        "Billing events",
        "--url",
        "https://hooks.example.com/kvitbit",
        "--topics",
        "document.issued,document.paid",
        "--json",
      ],
      { env: authedEnv, replies: [ok({ webhook, secret })] },
    );
    expect(json.code).toBe(0);
    expect(json.json).toEqual({ webhook, secret });
  });

  test("create lays flags over --input from a file and validates before sending", async () => {
    const file = `${await files.tempDir()}/webhook.json`;
    await files.write(
      file,
      jsonText({
        name: "From file",
        url: "https://old.example.com/hook",
        topics: ["document.issued"],
      }),
    );
    const result = await runCli(
      ["webhooks", "create", "--input", `@${file}`, "--url", "https://hooks.example.com/kvitbit"],
      { env: authedEnv, replies: [ok({ webhook, secret: "sec_123" })] },
    );
    expect(result.code).toBe(0);
    expect(result.requests[0]?.body).toEqual({
      name: "From file",
      url: "https://hooks.example.com/kvitbit",
      topics: ["document.issued"],
    });

    const badArray = await runCli(["webhooks", "create", "--input", "[1]", "--json"], {
      env: authedEnv,
    });
    expect(badArray.code).toBe(2);
    expect(badArray.requests).toHaveLength(0);
    expect(badArray.errorJson).toEqual({
      error: { code: "usage", message: "--input must be a JSON object." },
    });

    const badUrl = await runCli(
      [
        "webhooks",
        "create",
        "--name",
        "Bad",
        "--url",
        "http://insecure.example.com/hook",
        "--topics",
        "document.issued",
      ],
      { env: authedEnv },
    );
    expect(badUrl.code).toBe(2);
    expect(badUrl.requests).toHaveLength(0);

    const badTopic = await runCli(
      [
        "webhooks",
        "create",
        "--name",
        "Bad",
        "--url",
        "https://hooks.example.com/kvitbit",
        "--topics",
        "not.a.topic",
      ],
      { env: authedEnv },
    );
    expect(badTopic.code).toBe(2);
    expect(badTopic.requests).toHaveLength(0);
  });

  test("update patches fields from flags and --input in text and JSON", async () => {
    const patched = { ...webhook, name: "Renamed", enabled: false };
    const text = await runCli(
      [
        "webhooks",
        "update",
        webhook.id,
        "--name",
        "Renamed",
        "--enabled",
        "false",
        "--topics",
        "document.cancelled",
      ],
      { env: authedEnv, replies: [ok(patched)] },
    );
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("PATCH");
    expect(text.requests[0]?.url.href).toBe(`${base}/${webhook.id}`);
    expect(text.requests[0]?.body).toEqual({
      name: "Renamed",
      enabled: false,
      topics: ["document.cancelled"],
    });
    expect(text.stdout).toContain("name:                    Renamed");
    expect(text.stdout).toContain("enabled:                 false");

    const json = await runCli(
      [
        "webhooks",
        "update",
        webhook.id,
        "--input",
        '{"enabled":false}',
        "--enabled",
        "true",
        "--json",
      ],
      { env: authedEnv, replies: [ok(webhook)] },
    );
    expect(json.code).toBe(0);
    expect(json.requests[0]?.body).toEqual({ enabled: true });
    expect(json.json).toEqual(webhook);

    const badId = await runCli(["webhooks", "update", "not-a-uuid", "--enabled", "false"], {
      env: authedEnv,
    });
    expect(badId.code).toBe(2);
    expect(badId.requests).toHaveLength(0);
  });

  test("delete removes a webhook and confirms in text and JSON", async () => {
    const text = await runCli(["webhooks", "delete", webhook.id], {
      env: authedEnv,
      replies: [noContent],
    });
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("DELETE");
    expect(text.requests[0]?.url.href).toBe(`${base}/${webhook.id}`);
    expect(text.stdout).toBe(`Deleted webhook ${webhook.id}`);

    const json = await runCli(["webhooks", "delete", webhook.id, "--json"], {
      env: authedEnv,
      replies: [noContent],
    });
    expect(json.code).toBe(0);
    expect(json.json).toEqual({ id: webhook.id, deleted: true });
  });

  test("test sends a signed test event and prints result in text and JSON", async () => {
    const delivered = { delivered: true, status: 200, error: null };
    const text = await runCli(["webhooks", "test", webhook.id], {
      env: authedEnv,
      replies: [ok(delivered)],
    });
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("POST");
    expect(text.requests[0]?.url.href).toBe(`${base}/${webhook.id}/test`);
    expect(text.stdout).toBe("delivered: true\nstatus:    200\nerror:     -");

    const failed = { delivered: false, status: null, error: "connect ECONNREFUSED" };
    const json = await runCli(["webhooks", "test", webhook.id, "--json"], {
      env: authedEnv,
      replies: [ok(failed)],
    });
    expect(json.code).toBe(0);
    expect(json.json).toEqual(failed);
  });

  test("rotate-secret supports default and custom grace window, prints secret and expiry", async () => {
    const expiresAt = "2026-12-19T00:00:00.000Z";
    const rotated = {
      webhook: { ...webhook, previousSecretExpiresAt: expiresAt },
      secret: "whsec_rotated_new_secret",
      previousSecretExpiresAt: expiresAt,
    };

    const text = await runCli(
      ["webhooks", "rotate-secret", webhook.id, "--grace-seconds", "3600"],
      {
        env: authedEnv,
        replies: [ok(rotated)],
      },
    );
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("POST");
    expect(text.requests[0]?.url.href).toBe(`${base}/${webhook.id}/rotate-secret`);
    expect(text.requests[0]?.body).toEqual({ gracePeriodSeconds: 3600 });
    expect(text.stdout).toContain("secret:                  whsec_rotated_new_secret");
    expect(text.stdout).toContain(`previousSecretExpiresAt: ${expiresAt}`);
    expect(text.stdout).toContain("Save this signing secret now; it will not be shown again.");

    const immediate = {
      webhook,
      secret: "whsec_immediate_secret",
      previousSecretExpiresAt: null,
    };
    const zeroText = await runCli(
      ["webhooks", "rotate-secret", webhook.id, "--grace-seconds", "0"],
      {
        env: authedEnv,
        replies: [ok(immediate)],
      },
    );
    expect(zeroText.code).toBe(0);
    expect(zeroText.requests[0]?.body).toEqual({ gracePeriodSeconds: 0 });
    expect(zeroText.stdout).toContain("previousSecretExpiresAt: -");

    const defaultJson = await runCli(["webhooks", "rotate-secret", webhook.id, "--json"], {
      env: authedEnv,
      replies: [ok(rotated)],
    });
    expect(defaultJson.code).toBe(0);
    expect(defaultJson.requests[0]?.body).toEqual({});
    expect(defaultJson.json).toEqual(rotated);

    const invalidRuns = await Promise.all(
      Arr.map(["-1", "604801"], (bad) =>
        runCli(["webhooks", "rotate-secret", webhook.id, "--grace-seconds", bad], {
          env: authedEnv,
        }),
      ),
    );
    for (const invalid of invalidRuns) {
      expect(invalid.code).toBe(2);
      expect(invalid.requests).toHaveLength(0);
    }
  });

  test("expire-previous clears previous secret in text and JSON", async () => {
    const text = await runCli(["webhooks", "expire-previous", webhook.id], {
      env: authedEnv,
      replies: [ok(webhook)],
    });
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("POST");
    expect(text.requests[0]?.url.href).toBe(`${base}/${webhook.id}/expire-previous-secret`);
    expect(text.stdout).toContain("previousSecretExpiresAt: -");

    const json = await runCli(["webhooks", "expire-previous", webhook.id, "--json"], {
      env: authedEnv,
      replies: [ok(webhook)],
    });
    expect(json.code).toBe(0);
    expect(json.json).toEqual(webhook);
  });

  test("deliveries lists paginated deliveries in text and JSON and checks limit bounds", async () => {
    const pageBody = { items: [delivery, failedDelivery], nextCursor: "cur-2" };
    const text = await runCli(
      ["webhooks", "deliveries", webhook.id, "--cursor", "cur-1", "--limit", "10"],
      { env: authedEnv, replies: [ok(pageBody)] },
    );
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("GET");
    expect(text.requests[0]?.url.pathname).toBe(
      `/api/v1/workspaces/${WORKSPACE}/webhooks/${webhook.id}/deliveries`,
    );
    expect(text.requests[0]?.url.searchParams.get("cursor")).toBe("cur-1");
    expect(text.requests[0]?.url.searchParams.get("limit")).toBe("10");
    expect(text.stdout).toBe(
      `${delivery.id}  document.issued  delivered  200  attempt 1  ${delivery.createdAt}\n` +
        `${failedDelivery.id}  document.issued  failed  -  attempt 3  ${failedDelivery.createdAt}\n` +
        "More results: --cursor cur-2",
    );

    const empty = await runCli(["webhooks", "deliveries", webhook.id], {
      env: authedEnv,
      replies: [ok({ items: [], nextCursor: null })],
    });
    expect(empty.code).toBe(0);
    expect(empty.stdout).toBe("No results.");

    const json = await runCli(["webhooks", "deliveries", webhook.id, "--json"], {
      env: authedEnv,
      replies: [ok(pageBody)],
    });
    expect(json.code).toBe(0);
    expect(json.json).toEqual(pageBody);

    const badLimits = await Promise.all(
      Arr.map(["0", "101"], (limit) =>
        runCli(["webhooks", "deliveries", webhook.id, "--limit", limit], {
          env: authedEnv,
        }),
      ),
    );
    for (const bad of badLimits) {
      expect(bad.code).toBe(2);
      expect(bad.requests).toHaveLength(0);
    }
  });

  test("redeliver replays one delivery in text and JSON and validates both ids", async () => {
    const redelivered = {
      delivery: { ...delivery, id: id(52), redeliveredFromId: failedDelivery.id },
    };
    const text = await runCli(["webhooks", "redeliver", webhook.id, failedDelivery.id], {
      env: authedEnv,
      replies: [ok(redelivered)],
    });
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("POST");
    expect(text.requests[0]?.url.href).toBe(
      `${base}/${webhook.id}/deliveries/${failedDelivery.id}/redeliver`,
    );
    expect(text.stdout).toContain(`id:                ${id(52)}`);
    expect(text.stdout).toContain(`redeliveredFromId: ${failedDelivery.id}`);

    const json = await runCli(["webhooks", "redeliver", webhook.id, failedDelivery.id, "--json"], {
      env: authedEnv,
      replies: [ok(redelivered)],
    });
    expect(json.code).toBe(0);
    expect(json.json).toEqual(redelivered);

    const badDeliveryId = await runCli(["webhooks", "redeliver", webhook.id, "not-a-uuid"], {
      env: authedEnv,
    });
    expect(badDeliveryId.code).toBe(2);
    expect(badDeliveryId.requests).toHaveLength(0);
  });
});
