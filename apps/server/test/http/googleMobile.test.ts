import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { makeGoogleMobileHandler } from "../../src/auth/googleMobile";
import { makeHarness, ORIGIN } from "./harness";

const basePath = "/api/auth/google-mobile";
const callback = new URL("/api/auth/callback/google", ORIGIN).href;
const provider = "https://accounts.google.com/o/oauth2/v2/auth";
const sessionToken = "test-session-token";
const verifier = Str.repeat("a", 43);
const challenge = "ZtNPunH49FD35FWYhT5Tv8I7vRKQJ8uxMaL0_9eHjNA";
const callbackPattern = /^kvitbit:\/\/auth\/google\?code=[A-Za-z0-9_-]{43}$/u;
const prepareResponse = Schema.decodeUnknownEffect(Schema.Struct({ ticket: Schema.String }));

const bodyJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
);
const post = (path: string, input: Record<string, string | null>) =>
  new Request(`${ORIGIN}${basePath}/${path}`, {
    method: "POST",
    body: Effect.runSync(bodyJson(input)),
  });

test("Google browser callback exchanges a fresh session once, only for the matching verifier", async () => {
  const harness = makeHarness();
  let callbackURL = "";
  let token: string | null = null;
  let webCallback = false;
  const handler = await harness.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return makeGoogleMobileHandler({
        auth: {
          handler: async (incoming) => {
            if (incoming.url === callback) {
              const headers = new Headers({
                location: webCallback ? `${ORIGIN}/app/` : callbackURL,
              });
              if (token !== null) headers.set("set-auth-token", token);
              headers.append("set-cookie", "session=callback; HttpOnly");
              headers.append("set-cookie", "oauth-state=; Max-Age=0; HttpOnly");
              return new Response(null, { status: 302, headers });
            }
            expect(incoming.url).toBe(`${ORIGIN}/api/auth/sign-in/social`);
            expect(incoming.headers.get("origin")).toBe(ORIGIN);
            expect(incoming.headers.get("cookie")).toBeNull();
            const body = await incoming.json();
            expect(body).toMatchObject({
              provider: "google",
              requestSignUp: true,
              additionalData: { invitationToken: "test-invitation" },
            });
            const decoded = Schema.decodeUnknownOption(
              Schema.Struct({ callbackURL: Schema.String }),
            )(body);
            callbackURL = Option.getOrThrow(decoded).callbackURL;
            return new Response(null, {
              headers: { location: provider, "set-cookie": "oauth-state=test; HttpOnly" },
            });
          },
        },
        sql,
        origin: ORIGIN,
      });
    }),
  );

  const request = (input: Request) => harness.run(handler(input));
  try {
    const begin = async () => {
      const prepared = await request(
        post("prepare", { challenge, mode: "signup", invitationToken: "test-invitation" }),
      );
      expect(prepared.status).toBe(200);
      const { ticket } = await Effect.runPromise(prepareResponse(await prepared.json()));
      const start = () =>
        request(
          new Request(
            `${ORIGIN}${basePath}/start?ticket=${ticket}&callbackURL=https://other.example`,
            { headers: { cookie: "session=preexisting" } },
          ),
        );
      const started = await start();
      expect(started.headers.get("location")).toBe(provider);
      expect(started.headers.getSetCookie()).toEqual(["oauth-state=test; HttpOnly"]);
      expect((await start()).headers.get("location")).toBe("kvitbit://auth/google?error=google");
      const marker = new URL(callbackURL);
      expect(marker.searchParams.get("challenge")).toBeNull();
      const flow = marker.searchParams.get("flow");
      expect(flow).toBeString();
      expect(flow).not.toBe(ticket);
      expect(flow).not.toBe(challenge);
    };

    const finish = () =>
      request(new Request(callback, { headers: { cookie: "session=preexisting" } }));
    const expectRejected = async () => {
      const rejected = await finish();
      expect(rejected.headers.get("location")).toBe("kvitbit://auth/google?error=google");
      expect(rejected.headers.getSetCookie()).toEqual([]);
      expect(rejected.headers.get("set-auth-token")).toBeNull();
    };

    await begin();
    await expectRejected();
    token = sessionToken;
    await expectRejected();

    callbackURL = `${ORIGIN}${basePath}/finish?challenge=${challenge}`;
    await expectRejected();
    callbackURL = `${ORIGIN}${basePath}/finish?flow=${Str.repeat("x", 43)}`;
    await expectRejected();

    await begin();
    await harness.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE auth_ceremonies SET expires_at = now() WHERE kind = 'oauth_mobile' AND id LIKE 'google-mobile:flow:%'`;
      }),
    );
    await expectRejected();

    const expectRelayedError = async (error: string, expected = error) => {
      await begin();
      callbackURL += `&error=${error}`;
      const rejected = await finish();
      expect(rejected.headers.get("location")).toBe(`kvitbit://auth/google?error=${expected}`);
      expect(rejected.headers.getSetCookie()).toEqual([]);
      expect(rejected.headers.get("set-auth-token")).toBeNull();
      await expectRejected();
    };
    await expectRelayedError("google_email_not_authoritative");
    await expectRelayedError("google_invitation_email_mismatch");
    await expectRelayedError("arbitrary_error", "google");

    await begin();
    const completions = await Promise.all([finish(), finish()]);
    expect(
      Arr.filter(completions, (response) =>
        callbackPattern.test(response.headers.get("location") ?? ""),
      ),
    ).toHaveLength(1);
    const finished = Option.getOrThrow(
      Arr.findFirst(completions, (response) =>
        callbackPattern.test(response.headers.get("location") ?? ""),
      ),
    );
    expect(finished.headers.get("set-auth-token")).toBeNull();
    expect(finished.headers.getSetCookie()).toEqual([]);
    await expectRejected();
    expect(finished.headers.get("cache-control")).toBe("no-store");
    const location = new URL(finished.headers.get("location") ?? "");
    expect(location.href).toMatch(callbackPattern);
    const code = location.searchParams.get("code");
    expect((await request(post("exchange", { code, verifier: Str.repeat("b", 43) }))).status).toBe(
      400,
    );
    const exchanges = await Promise.all([
      request(post("exchange", { code, verifier })),
      request(post("exchange", { code, verifier })),
    ]);
    expect(Arr.map(exchanges, (response) => response.status).sort()).toEqual([200, 400]);
    expect(
      Option.getOrUndefined(Arr.findFirst(exchanges, (response) => response.ok))?.headers.get(
        "set-auth-token",
      ),
    ).toBe(sessionToken);

    await begin();
    const expired = new URL((await finish()).headers.get("location") ?? "").searchParams.get(
      "code",
    );
    await harness.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE auth_ceremonies SET expires_at = now() WHERE kind = 'oauth_mobile' AND id LIKE 'google-mobile:exchange:%'`;
      }),
    );
    expect((await request(post("exchange", { code: expired, verifier }))).status).toBe(400);

    webCallback = true;
    const web = await finish();
    expect(web.headers.get("location")).toBe(`${ORIGIN}/app/`);
    expect(web.headers.get("set-auth-token")).toBe(sessionToken);
    expect(web.headers.getSetCookie()).toEqual([
      "session=callback; HttpOnly",
      "oauth-state=; Max-Age=0; HttpOnly",
    ]);
  } finally {
    await harness.dispose();
  }
});
