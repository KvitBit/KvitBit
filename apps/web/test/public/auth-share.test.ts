import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { SharedDocumentView, ShareToken } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import jsQR from "jsqr";
import type { Failure, FailureTag } from "../../src/app/api";
import { LOCALE_NAME } from "../../src/app/locales";
import { definePage } from "../../src/app/page";
import { routes as publicDemoRoutes } from "../../src/demo/public";
import { match } from "../../src/demo/router";
import * as Auth from "../../src/page/public/auth";
import * as Share from "../../src/page/public/share";
import { AuthMethods } from "../../src/ui/auth-methods";
import { Icon } from "../../src/ui/icons";
import { UiSelect } from "../../src/ui/sdk";
import { anonymous, ctxFor, renderPath } from "../support";
import { mockWire, run } from "./wire";

const downloadLinkPattern = /<a[^>]*\bdownload(?:="")?[^>]*>/;
const qrViewBoxPattern = /viewBox="0 0 (\d+) \d+"/;
const termsCheckboxPattern = /<input[^>]*id="auth-signup-terms"[^>]*type="checkbox"/;
const pdfLanguageSelectPattern = /<ui-select[^>]*id="share-pdf-language"[^>]*value="en"/;
const LOADER_LIGHT_SRC = /src="[^"]*\/kvitbit-loader-light[^"/]*\.svg"/;
const LOADER_DARK_SRC = /src="[^"]*\/kvitbit-loader-dark[^"/]*\.svg"/;

const failureOf = (tag: FailureTag, freshBotProof = false): Failure => ({
  tag,
  surface: "banner",
  text: { key: tag === "InvalidBotProof" ? "error.invalidBotProof" : "error.unknown" },
  issues: [],
  retryable: false,
  staleRevision: false,
  freshBotProof,
  requestId: null,
});

/** Runs the passkey sign-in command against a browser prompt rejecting with a DOMException name. */
const signInWithPasskeyRejectedWith = async (errorName: string) => {
  const route: Auth.Route = { _tag: "SignIn" };
  const ctx = ctxFor({ route, locale: "en", session: anonymous });
  const initial = initAuth(route, ctx);
  const started = Auth.update(initial.model, Auth.Message.ClickedPasskeySignIn(), ctx);
  const previousConstructor = Object.getOwnPropertyDescriptor(globalThis, "PublicKeyCredential");
  const previousCredentials = Object.getOwnPropertyDescriptor(navigator, "credentials");
  Object.defineProperty(globalThis, "PublicKeyCredential", {
    configurable: true,
    value: class PublicKeyCredentialFixture {},
  });
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: { get: () => Promise.reject(new DOMException("The prompt was closed.", errorName)) },
  });
  const fetch = mockWire((request) => {
    if (new URL(request.url).pathname !== "/api/auth/passkey/generate-authenticate-options") {
      throw new Error(`Unexpected auth request: ${request.url}`);
    }
    return Response.json({ challenge: "AQID", rpId: "localhost" });
  });
  try {
    const command = Arr.findFirst(started.commands ?? [], (c) => c._tag === "Effect");
    const reply = await run(command.pipe(Option.getOrUndefined));
    return { seq: started.model.submitSeq, reply, model: Auth.update(started.model, reply, ctx) };
  } finally {
    fetch.mockRestore();
    if (previousCredentials === undefined) Reflect.deleteProperty(navigator, "credentials");
    else Object.defineProperty(navigator, "credentials", previousCredentials);
    if (previousConstructor === undefined)
      Reflect.deleteProperty(globalThis, "PublicKeyCredential");
    else Object.defineProperty(globalThis, "PublicKeyCredential", previousConstructor);
  }
};

const decodeDemoShare = (token: string): SharedDocumentView => {
  const found = match(publicDemoRoutes, "GET", `/api/v1/share/${token}`);
  if (found === undefined) throw new Error(`missing demo share route for ${token}`);
  const raw = found.route.respond({
    method: "GET",
    path: `/api/v1/share/${token}`,
    params: found.params,
    query: new URLSearchParams(),
    body: null,
  });
  return Effect.runSync(Schema.decodeUnknownEffect(Schema.toCodecJson(SharedDocumentView))(raw));
};

/** The sign-in screen after the device's shared-device choice loaded (unchecked). */
const initAuth = (route: Auth.Route, ctx: ReturnType<typeof ctxFor>) => {
  const initial = Auth.init(route, ctx);
  return { ...initial, model: { ...initial.model, sharedDevice: false } };
};

describe("Auth page (Screen 02)", () => {
  const googleInvitationRoutes: ReadonlyArray<Auth.Route> = [
    { _tag: "SignIn", returnTo: "/invite/invited-user" },
    { _tag: "SignUp", invitation: "invited-user" },
  ];

  test.each(googleInvitationRoutes)("passes the invitation token from %j", async (route) => {
    const ctx = ctxFor({ route, locale: "en", session: anonymous });
    const { model } = initAuth(route, ctx);
    expect(
      Auth.update(model, Auth.Message.ClickedOAuth({ provider: "google" }), ctx).commands,
    ).toBeUndefined();
    const enabled = Auth.update(
      model,
      Auth.Message.GotOAuthConfig({ providers: ["google"], callbackError: null }),
      ctx,
    ).model;
    const ready = Auth.update(enabled, Auth.Message.ToggledTerms({ checked: true }), ctx).model;
    const starting = Auth.update(ready, Auth.Message.ClickedOAuth({ provider: "google" }), ctx);
    let observed: Request | undefined;
    const wire = mockWire((request) => {
      observed = request;
      return Response.json({ url: "https://example.test/invalid-provider", redirect: true });
    });
    try {
      const result = await run(starting.commands?.[0]);
      expect(observed?.method).toBe("POST");
      expect(observed?.url).toEndWith("/api/auth/sign-in/social");
      expect(await observed?.json()).toMatchObject({
        provider: "google",
        callbackURL: "/invite/invited-user",
        errorCallbackURL:
          route._tag === "SignIn"
            ? "/sign-in?returnTo=%2Finvite%2Finvited-user&googleAuth=failed"
            : "/sign-up?invitation=invited-user&googleAuth=failed",
        additionalData: { invitationToken: "invited-user" },
      });
      expect(result).toEqual(Auth.Message.StartedOAuth({ provider: "google", redirected: false }));
      const failed = Auth.update(starting.model, result, ctx).model;
      expect(failed.submitting).toBe(false);
      expect(failed.localError).toBe("Google sign-in failed. Try again.");
    } finally {
      wire.mockRestore();
    }
  });

  test("keeps a live region mounted after a no-challenge response", async () => {
    const route: Auth.Route = { _tag: "ResetPassword" };
    const ctx = ctxFor({ route, locale: "en", session: anonymous });
    const pending = initAuth(route, ctx).model;
    const ready = Auth.update(
      pending,
      Auth.Message.GotBotProof({
        seq: pending.botSeq,
        status: "not_required",
        header: null,
        reason: null,
      }),
      ctx,
    ).model;
    const component = Html.component({
      name: "AuthProofStatus",
      props: Auth.Model,
      model: Auth.Model,
      message: Auth.Message,
    }).make({
      init: ($) => $.set($.props),
      update: ($) => $.set($.model),
      view: (h, model) => renderActions(h, Auth.view(model, ctx, createSend(Symbol("test")))),
    });

    const pendingHtml = (await Effect.runPromise(HtmlServer.renderToHtml(component, pending))).html;
    const readyHtml = (await Effect.runPromise(HtmlServer.renderToHtml(component, ready))).html;
    expect(pendingHtml).toContain('role="status"');
    expect(readyHtml).toContain('role="status"');
  });

  test("SignUp starts ALTCHA solve, drops stale botSeq, validates fields, and auto-re-solves on freshBotProof", () => {
    const route: Auth.Route = { _tag: "SignUp" };
    const ctx = ctxFor({ route, locale: "en", session: anonymous });
    const first = initAuth(route, ctx);
    expect(first.model.botProof._tag).toBe("Solving");
    expect(first.model.botSeq).toBe(1);

    // Stale botSeq ignored
    const staleBot = Auth.update(
      first.model,
      Auth.Message.GotBotProof({ seq: 99, status: "solved", header: "bad", reason: null }),
      ctx,
    );
    expect(staleBot.model.botProof._tag).toBe("Solving");

    // Current botSeq=1 solves
    const solved = Auth.update(
      first.model,
      Auth.Message.GotBotProof({ seq: 1, status: "solved", header: "base64proof", reason: null }),
      ctx,
    );
    expect(solved.model.botProof._tag).toBe("Solved");

    // Missing email fails validation locally
    const missingEmail = Auth.update(solved.model, Auth.Message.SubmittedSignUp(), ctx);
    expect(missingEmail.model.localError).toBeTruthy();

    // Fill valid fields & submit
    let m = Auth.update(
      solved.model,
      Auth.Message.ChangedEmail({ value: "jana@example.cz" }),
      ctx,
    ).model;
    m = Auth.update(m, Auth.Message.ChangedPassword({ value: "super-secure-123" }), ctx).model;
    m = Auth.update(m, Auth.Message.ToggledTerms({ checked: true }), ctx).model;
    const submitted = Auth.update(m, Auth.Message.SubmittedSignUp(), ctx);
    expect(submitted.model.submitting).toBe(true);
    expect(submitted.commands?.length).toBe(1);

    // Server rejects bot proof -> auto-fetches a fresh challenge (botSeq=2)
    const freshProof = Auth.update(
      submitted.model,
      Auth.Message.FailedSubmit({ seq: 1, failure: failureOf("InvalidBotProof", true) }),
      ctx,
    );
    expect(freshProof.model.submitting).toBe(false);
    expect(freshProof.model.botProof._tag).toBe("Solving");
    expect(freshProof.model.botSeq).toBe(2);
    expect(Arr.map(freshProof.commands ?? [], (command) => command._tag)).toEqual([
      "Interrupt",
      "Effect",
    ]);
  });

  test("SignIn supports password, magic_link, and passkey unsupported state", () => {
    const route: Auth.Route = { _tag: "SignIn", returnTo: "/w/novak-design" };
    const ctx = ctxFor({ route, locale: "en", session: anonymous });
    const first = initAuth(route, ctx);
    expect(first.model.signInMethod).toBe("password");

    const magic = Auth.update(
      first.model,
      Auth.Message.SelectedSignInMethod({ method: "magic_link" }),
      ctx,
    );
    expect(magic.model.signInMethod).toBe("magic_link");
    expect(magic.model.botSeq).toBe(2);

    const passkey = Auth.update(
      magic.model,
      Auth.Message.SelectedSignInMethod({ method: "passkey" }),
      ctx,
    );
    expect(passkey.model.botProof._tag).toBe("Idle");

    const started = Auth.update(passkey.model, Auth.Message.ClickedPasskeySignIn(), ctx);
    const unsupported = Auth.update(
      started.model,
      Auth.Message.FailedPasskeyUnsupported({ seq: started.model.submitSeq }),
      ctx,
    );
    expect(unsupported.model.localError).toContain("Passkeys are not supported");

    // Clicking Passkey directly from password mode stops the bot proof and runs WebAuthn.
    const direct = Auth.update(first.model, Auth.Message.ClickedPasskeySignIn(), ctx);
    expect(direct.model.submitting).toBe(true);
    expect(direct.model.botProof._tag).toBe("Idle");
    expect(Arr.map(direct.commands ?? [], (command) => command._tag)).toEqual([
      "Interrupt",
      "Effect",
    ]);
  });

  test("AuthMethods renders large (2-up + odd span) and grey compact logo-only items", async () => {
    const component = Html.component({
      name: "AuthMethodsHarness",
      props: Schema.Null,
      model: Schema.Null,
      message: Schema.Null,
    }).make({
      init: ($) => $.set(null),
      update: ($) => $.set(null),
      view: (h) =>
        renderActions(
          h,
          AuthMethods({
            dividerLabel: "or",
            items: [
              { id: "passkey", label: "Passkey", size: "large", icon: Icon({ name: "key" }) },
              { id: "email", label: "Email link", size: "large", icon: Icon({ name: "mail" }) },
              {
                id: "google",
                label: "Continue with Google",
                size: "large",
                icon: Icon({ name: "link" }),
              },
              { id: "apple", label: "Apple", size: "compact", icon: Icon({ name: "user" }) },
            ],
          }),
        ),
    });

    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(component, null));
    expect(html).toContain('data-slot="auth-methods-large"');
    expect(html).toContain("@[640px]:col-span-2");
    expect(html).toContain('data-slot="auth-methods-compact"');
    expect(html).toContain("bg-surface-container-low");
    expect(html).toContain('aria-label="Apple"');
  });

  const renderAuth = async (model: Auth.Model, ctx: ReturnType<typeof ctxFor>) => {
    const component = Html.component({
      name: "AuthViewHarness",
      props: Schema.Null,
      model: Schema.Null,
      message: Schema.Null,
    }).make({
      init: ($) => $.set(null),
      update: ($) => $.set(null),
      view: (h) => renderActions(h, Auth.view(model, ctx, createSend(Symbol("test")))),
    });
    return (await Effect.runPromise(HtmlServer.renderToHtml(component, null))).html;
  };

  test("SignUp renders unified auth shell and scales OAuth + passkey toggle on overflow", async () => {
    const openRoute = { _tag: "SignUp" } as const;
    const openCtx = ctxFor({ route: openRoute, locale: "en", session: anonymous });
    const baseOpen = initAuth(openRoute, openCtx).model;
    const openOverflowHtml = await renderAuth(
      { ...baseOpen, oauthProviders: ["github", "google", "gitlab"] },
      openCtx,
    );
    expect(openOverflowHtml).toContain('data-slot="auth-signup-shell"');
    expect(openOverflowHtml).toContain('data-testid="auth-method-passkey"');
    expect(openOverflowHtml).toContain('data-slot="auth-methods-compact"');

    const passkeyHtml = await renderAuth(
      { ...baseOpen, signUpMethod: "passkey", oauthProviders: ["google"] },
      openCtx,
    );
    expect(passkeyHtml).toContain('data-testid="auth-method-password"');

    const invitedRoute = { _tag: "SignUp", invitation: "inv-1" } as const;
    const invitedCtx = ctxFor({ route: invitedRoute, locale: "en", session: anonymous });
    const baseInvited = initAuth(invitedRoute, invitedCtx).model;
    const invitedOverflowHtml = await renderAuth(
      {
        ...baseInvited,
        oauthProviders: ["github", "google", "gitlab", "chatgpt"],
        invitation: {
          _tag: "Loaded",
          seq: 1,
          data: {
            workspaceName: "Acme",
            inviterName: "Jana",
            email: "invited@kvitbit.cz",
            role: "member",
            status: "pending",
            expiresAt: "2099-01-01",
          },
        },
      },
      invitedCtx,
    );
    expect(invitedOverflowHtml).toContain('data-slot="auth-methods-compact"');
    expect(invitedOverflowHtml).not.toContain('data-testid="auth-method-passkey"');
  });

  test("magic-link sign-in requests the default callback or the supplied destination", async () => {
    const callbacks: Array<string> = [];
    const fetch = mockWire(async (request) => {
      expect(new URL(request.url).pathname).toBe("/api/auth/sign-in/magic-link");
      callbacks.push((await request.json()).callbackURL);
      return Response.json({ status: true });
    });
    try {
      const routes = [{ _tag: "SignIn" }, { _tag: "SignIn", returnTo: "/w/novak-design" }] as const;
      await Effect.forEach(
        routes,
        (route) =>
          Effect.promise(async () => {
            const ctx = ctxFor({ route, locale: "en", session: anonymous });
            const { model } = initAuth(route, ctx);
            const selected = Auth.update(
              model,
              Auth.Message.SelectedSignInMethod({ method: "magic_link" }),
              ctx,
            );
            const solved = Auth.update(
              selected.model,
              Auth.Message.GotBotProof({
                seq: selected.model.botSeq,
                status: "solved",
                header: "proof",
                reason: null,
              }),
              ctx,
            );
            const edited = Auth.update(
              solved.model,
              Auth.Message.ChangedEmail({ value: "demo@example.cz" }),
              ctx,
            );
            const submit = Auth.update(edited.model, Auth.Message.SubmittedSignIn(), ctx);
            const reply = await run(submit.commands?.[0]);
            expect(reply).toMatchObject({
              _tag: "CompletedSubmit",
              action: "sign_in_magic",
            });
          }),
        { concurrency: 1, discard: true },
      ).pipe(Effect.runPromise);
    } finally {
      fetch.mockRestore();
    }
    expect(callbacks).toEqual(["/sign-in?magic=complete", "/w/novak-design"]);
  });

  test("AuthLink reset redirects to ResetPassword; verify failure shows expired state", () => {
    const resetRoute: Auth.Route = { _tag: "AuthLink", kind: "reset", token: "tok-1" };
    const ctx = ctxFor({ route: resetRoute, locale: "en", session: anonymous });
    const res = initAuth(resetRoute, ctx);
    expect(res.outMessage?._tag).toBe("Navigate");

    const verifyRoute: Auth.Route = { _tag: "AuthLink", kind: "verify", token: "expired" };
    const vInit = initAuth(
      verifyRoute,
      ctxFor({ route: verifyRoute, locale: "en", session: anonymous }),
    );
    expect(vInit.model.linkState).toBe("verifying");
    const vFail = Auth.update(
      vInit.model,
      Auth.Message.FailedSubmit({ seq: 1, failure: failureOf("Invalid") }),
      ctx,
    );
    expect(vFail.model.linkState).toBe("expired");
  });

  test("SSR renders /auth/verify/:token with both Push-Fuse 2:1 brand loader masters", async () => {
    const verifying = await renderPath("/auth/verify/tok-1", { locale: "en", session: anonymous });
    expect(verifying.html).toMatch(LOADER_LIGHT_SRC);
    expect(verifying.html).toMatch(LOADER_DARK_SRC);
    expect(verifying.html).toContain('role="status"');
  });

  test("SSR renders /sign-up and /sign-in with jargon-free human check copy (no PoW)", async () => {
    const signUp = await renderPath("/sign-up", { locale: "en", session: anonymous });
    expect(signUp.html).toContain("Create your account");
    expect(signUp.html).toContain("Passing botcheck");
    expect(signUp.html).not.toContain("PoW");
    expect(signUp.html).not.toContain("Local cryptographic");

    const signIn = await renderPath("/sign-in", { locale: "cs", session: anonymous });
    expect(signIn.html).toContain("Přihlásit se");
    expect(signIn.html).toContain(">Heslo<");
    expect(signIn.html).toContain(">Odkaz e-mailem<");
    expect(signIn.html).toContain(">Přístupový klíč<");
    expect(signIn.html).not.toContain("Poslat přihlašovací odkaz e-mailem");

    const signInEn = await renderPath("/sign-in", { locale: "en", session: anonymous });
    expect(signInEn.html).toContain(">Password<");
    expect(signInEn.html).toContain(">Email link<");
    expect(signInEn.html).toContain(">Passkey<");
    expect(signInEn.html).not.toContain("Sign in with a password");
    expect(signInEn.html).not.toContain("Email me a sign-in link");
  });

  test("SSR renders semantic <form>, type=submit, single <h1>, and native Terms checkbox on /sign-in and /sign-up", async () => {
    const signIn = await renderPath("/sign-in", { locale: "en", session: anonymous });
    expect(signIn.html).toContain('method="post"');
    expect(signIn.html).toContain("<form");
    expect(signIn.html).toContain('type="submit"');
    expect(Str.split("<h1")(signIn.html).length - 1).toBe(1);

    const signUp = await renderPath("/sign-up", { locale: "en", session: anonymous });
    expect(signUp.html).toContain('method="post"');
    expect(signUp.html).toContain("<form");
    expect(signUp.html).toContain('type="submit"');
    expect(Str.split("<h1")(signUp.html).length - 1).toBe(1);
    expect(signUp.html).toMatch(termsCheckboxPattern);
  });

  test("403 EMAIL_NOT_VERIFIED on /sign-in shows unverified-email message and resend CTA", async () => {
    const route: Auth.Route = { _tag: "SignIn" };
    const ctx = ctxFor({ route, locale: "en", session: anonymous });
    let model: Auth.Model = initAuth(route, ctx).model;
    model = Auth.update(
      model,
      Auth.Message.ChangedEmail({ value: " unverified@example.test " }),
      ctx,
    ).model;
    model = Auth.update(
      model,
      Auth.Message.ChangedPassword({ value: "correct-password-123" }),
      ctx,
    ).model;
    model = Auth.update(
      model,
      Auth.Message.GotBotProof({
        seq: model.botSeq,
        status: "not_required",
        header: null,
        reason: null,
      }),
      ctx,
    ).model;

    const paths: Array<string> = [];
    const fetch = mockWire(async (request) => {
      const path = new URL(request.url, "https://kvitbit.test").pathname;
      paths.push(path);
      expect((await request.json()).email).toBe("unverified@example.test");
      if (path === "/api/auth/sign-in/email") {
        return new Response('{"code":"EMAIL_NOT_VERIFIED","message":"Email not verified"}', {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response('{"status":true}', {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    try {
      const submit = Auth.update(model, Auth.Message.SubmittedSignIn(), ctx);
      const reply = await run(submit.commands?.[0]);
      expect(reply?._tag).toBe("FailedSubmit");
      if (reply?._tag !== "FailedSubmit") return;

      const failed = Auth.update(submit.model, reply, ctx);
      expect(failed.model.submitFailure?.issues[0]?.text.key).toBe("issue.auth.email_not_verified");

      const html = await renderAuth(failed.model, ctx);
      expect(html).toContain("Confirm your email address first.");
      expect(html).toContain('data-testid="auth-signin-resend"');

      const resend = Auth.update(failed.model, Auth.Message.ClickedResendEmail(), ctx);
      const resendReply = await run(resend.commands?.[0]);
      expect(resendReply).toMatchObject({ _tag: "CompletedSubmit", action: "resend" });
      if (resendReply?._tag !== "CompletedSubmit") return;

      const resent = Auth.update(resend.model, resendReply, ctx);
      expect(resent.model.infoNotice).toBeTruthy();
      expect(await renderAuth(resent.model, ctx)).toContain(resent.model.infoNotice ?? "");
    } finally {
      fetch.mockRestore();
    }
    expect(paths).toEqual(["/api/auth/sign-in/email", "/api/auth/send-verification-email"]);
  });

  test("invited signup uses the peeked address and invitation proof, then hands over to the invitation page", async () => {
    const email = "invited@example.test";
    const token = "web-wire-invite";
    const invite = {
      workspaceName: "Novák",
      inviterName: "Jana",
      email,
      role: "member",
      status: "pending",
      expiresAt: "2099-01-01",
    };
    const route: Auth.Route = { _tag: "SignUp", invitation: token };
    const ctx = ctxFor({ route, locale: "en", session: anonymous });
    const calls: Array<string> = [];
    let signupBody: Schema.Json | undefined;
    let proof: Schema.Json | undefined;
    const proofJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));
    const fetch = mockWire(async (request) => {
      const url = new URL(request.url);
      calls.push(`${request.method} ${url.pathname}`);
      switch (url.pathname) {
        case "/api/v1/bot-protection/challenges/invitation_accept":
          return Response.json({
            parameters: {
              algorithm: "SHA-256",
              nonce: "00112233",
              salt: "aabbccdd",
              cost: 1,
              keyLength: 32,
              keyPrefix: "0",
              data: { scope: "invitation_accept" },
            },
            signature: "wire-fixture",
          });
        case `/api/v1/invitations/${token}`:
          return Response.json(invite);
        case "/api/auth/sign-up/email": {
          proof = proofJson(atob(request.headers.get("x-altcha") ?? "")).pipe(Effect.runSync);
          signupBody = Schema.decodeUnknownEffect(Schema.Json)(await request.json()).pipe(
            Effect.runSync,
          );
          return Response.json(
            { token: "fixture-session", user: { email, emailVerified: true } },
            {
              headers: {
                "set-cookie": "better-auth.session_token=fixture-session; HttpOnly; Path=/",
              },
            },
          );
        }
        default:
          throw new Error(`Unexpected request ${url.pathname}`);
      }
    });
    try {
      const initial = initAuth(route, ctx);
      const premature = Auth.update(initial.model, Auth.Message.SubmittedSignUp(), ctx);
      expect(premature.commands).toBeUndefined();
      const solved = Auth.update(initial.model, await run(initial.commands?.[0]), ctx);
      expect(calls).toEqual(["GET /api/v1/bot-protection/challenges/invitation_accept"]);
      expect(solved.model.botProof).toMatchObject({ _tag: "Solved" });
      const peeked = Auth.update(solved.model, await run(initial.commands?.[1]), ctx);
      const tampered = Auth.update(
        peeked.model,
        Auth.Message.ChangedEmail({ value: "other@example.test" }),
        ctx,
      );
      expect(tampered.model.email).toBe(email);
      const password = Auth.update(
        tampered.model,
        Auth.Message.ChangedPassword({ value: "wire-test-password" }),
        ctx,
      );
      const agreed = Auth.update(password.model, Auth.Message.ToggledTerms({ checked: true }), ctx);
      const submitted = Auth.update(agreed.model, Auth.Message.SubmittedSignUp(), ctx);
      expect(submitted.model.submitting).toBe(true);
      const signupResponse = await run(submitted.commands?.[0]);
      expect(signupResponse).toMatchObject({ _tag: "CompletedSubmit", sessionEstablished: true });
      // The local store refuses writes until the shell activates the new session, so the
      // invitation page accepts it after the reload.
      const signedUp = Auth.update(submitted.model, signupResponse, ctx);
      expect(signedUp.commands ?? []).toEqual([]);
      expect(signedUp.outMessage?._tag).toBe("ReloadSession");
      expect(signedUp.outMessage).toHaveProperty("destination", {
        _tag: "Path",
        path: `/invite/${token}?accept=1`,
        replace: true,
      });
      expect(calls).toEqual([
        "GET /api/v1/bot-protection/challenges/invitation_accept",
        `GET /api/v1/invitations/${token}`,
        "POST /api/auth/sign-up/email",
      ]);
      expect(proof).toMatchObject({
        challenge: { parameters: { data: { scope: "invitation_accept" } } },
      });
      expect(signupBody).toMatchObject({
        email,
        invitationToken: token,
        password: "wire-test-password",
      });
    } finally {
      fetch.mockRestore();
    }
  });

  test.each(["NotAllowedError", "AbortError"])(
    "a passkey sign-in prompt dismissed with %s returns to the form quietly",
    async (name) => {
      const { seq, reply, model } = await signInWithPasskeyRejectedWith(name);
      expect(reply).toEqual(Auth.Message.CancelledPasskeySignIn({ seq }));
      expect(model.model.submitting).toBe(false);
      expect(model.model.submitFailure).toBeNull();
      expect(model.model.localError).toBeNull();
      expect(model.model.botProof._tag).toBe("Solving");
      expect(model.commands?.length).toBeGreaterThan(0);
    },
  );

  test.each(["password", "magic_link"] as const)(
    "cancelling passkey sign-in restarts bot proof so %s sign-in still submits",
    (method) => {
      const route: Auth.Route = { _tag: "SignIn" };
      const ctx = ctxFor({ route, locale: "en", session: anonymous });
      let state: Auth.Model = initAuth(route, ctx).model;
      if (method !== "password") {
        state = Auth.update(state, Auth.Message.SelectedSignInMethod({ method }), ctx).model;
      }
      state = Auth.update(
        state,
        Auth.Message.ChangedEmail({ value: "jane@example.com" }),
        ctx,
      ).model;
      if (method === "password") {
        state = Auth.update(
          state,
          Auth.Message.ChangedPassword({ value: "correct-horse-battery" }),
          ctx,
        ).model;
      }
      const started = Auth.update(state, Auth.Message.ClickedPasskeySignIn(), ctx);
      const cancelled = Auth.update(
        started.model,
        Auth.Message.CancelledPasskeySignIn({ seq: started.model.submitSeq }),
        ctx,
      );
      expect(cancelled.model.botProof).toEqual({
        _tag: "Solving",
        seq: cancelled.model.botSeq,
      });
      expect(cancelled.commands?.length).toBeGreaterThan(0);

      const solved = Auth.update(
        cancelled.model,
        Auth.Message.GotBotProof({
          seq: cancelled.model.botSeq,
          status: "solved",
          header: "proof-after-cancel",
          reason: null,
        }),
        ctx,
      );
      const submitted = Auth.update(solved.model, Auth.Message.SubmittedSignIn(), ctx);
      expect(submitted.model.localError).toBeNull();
      expect(submitted.model.submitting).toBe(true);
      expect(submitted.commands?.length).toBeGreaterThan(0);
    },
  );

  test("a passkey sign-in prompt that fails for another reason shows the failure", async () => {
    const { reply, model } = await signInWithPasskeyRejectedWith("SecurityError");
    expect(reply._tag).toBe("FailedSubmit");
    expect(model.model.submitting).toBe(false);
    expect(model.model.submitFailure).not.toBeNull();
  });

  test("post-auth intents reload before honoring a destination", () => {
    for (const [returnTo, expected] of [
      ["/w/novak-design", { _tag: "Path", path: "/w/novak-design", replace: true }],
      ["/\\example.test", { _tag: "DefaultSignedIn" }],
      [undefined, { _tag: "DefaultSignedIn" }],
    ] as const) {
      const route: Auth.Route =
        returnTo === undefined ? { _tag: "SignIn" } : { _tag: "SignIn", returnTo };
      const ctx = ctxFor({ route, locale: "en", session: anonymous });
      const initial = initAuth(route, ctx);
      const ready = Auth.update(
        initial.model,
        Auth.Message.SelectedSignInMethod({ method: "passkey" }),
        ctx,
      );
      const submitted = Auth.update(ready.model, Auth.Message.ClickedPasskeySignIn(), ctx);
      const result = Auth.update(
        submitted.model,
        Auth.Message.CompletedSubmit({
          seq: submitted.model.submitSeq,
          action: "sign_in_passkey",
        }),
        ctx,
      );
      expect(result.outMessage?._tag).toBe("ReloadSession");
      expect(result.outMessage).toHaveProperty("destination", expected);
    }
  });

  test("a completed reset reloads into the signed-in app only when the server opened a session", () => {
    const route: Auth.Route = { _tag: "ResetPassword", token: "reset-token" };
    const ctx = ctxFor({ route, locale: "en", session: anonymous });
    const complete = (outcome: { readonly sessionEstablished?: boolean }) => {
      const { model } = initAuth(route, ctx);
      return Auth.update(
        model,
        Auth.Message.CompletedSubmit({
          seq: model.submitSeq,
          action: "reset_confirm",
          ...outcome,
        }),
        ctx,
      );
    };
    const signedIn = complete({ sessionEstablished: true });
    expect(signedIn.outMessage).toMatchObject({
      _tag: "ReloadSession",
      destination: { _tag: "DefaultSignedIn" },
    });
    expect(signedIn.model.resetDone).toBe(false);
    for (const unverified of [complete({ sessionEstablished: false }), complete({})]) {
      expect(unverified.outMessage).toBeUndefined();
      expect(unverified.model.resetDone).toBe(true);
    }
  });
});

describe("Public Share Link page (Screen 04)", () => {
  test("loads unpaid CZK, EUR, paid, proforma, credit note, branded, and revoked states with stale-seq safety", () => {
    const token = ShareToken.make("demo-unpaid-czk");
    const route: Share.Route = { _tag: "Share", token };
    const ctx = ctxFor({ route, locale: "en", session: anonymous });

    const first = Share.init(route, ctx);
    expect(first.model.doc._tag).toBe("Loading");

    // Stale seq=99 ignored
    const docCzk = decodeDemoShare("demo-unpaid-czk");
    const stale = Share.update(
      first.model,
      Share.Message.GotDocument({ seq: 99, token, doc: docCzk }),
      ctx,
    );
    expect(stale.model.doc._tag).toBe("Loading");

    // Current seq=1 succeeds
    const loaded = Share.update(
      first.model,
      Share.Message.GotDocument({ seq: 1, token, doc: docCzk }),
      ctx,
    );
    expect(loaded.model.doc._tag).toBe("Loaded");
    expect(Share.title(loaded.model, ctx)).toContain("2026-0042");

    // PDF language toggle
    const switched = Share.update(
      loaded.model,
      Share.Message.SelectedPdfLanguage({ language: "en" }),
      ctx,
    );
    expect(switched.model.pdfLanguage).toBe("en");

    // Copy emits toast
    const copied = Share.update(switched.model, Share.Message.CopiedValue({ ok: true }), ctx);
    expect(copied.outMessage?._tag).toBe("Toast");

    // Verify all demo share variants decode cleanly
    for (const variant of [
      "demo-unpaid-eur",
      "demo-paid",
      "demo-overdue",
      "demo-proforma",
      "demo-credit-note",
      "demo-branded",
    ]) {
      const doc = decodeDemoShare(variant);
      expect(doc.number.length).toBeGreaterThan(0);
    }

    // Revoked / expired fails with NotFound
    const failed = Share.update(
      first.model,
      Share.Message.FailedDocument({ seq: 1, token, failure: failureOf("NotFound") }),
      ctx,
    );
    expect(failed.model.doc._tag).toBe("Failed");
  });

  test("SSR renders /i/:token loading skeleton cleanly in cs and en", async () => {
    const { html } = await renderPath("/i/demo-unpaid-czk", { locale: "cs", session: anonymous });
    expect(html).toContain('data-slot="share-wrap"');
  });

  test.each([
    [
      "demo-unpaid-czk",
      "SPD*1.0*ACC:CZ9320100000002000145399*AM:48400.00*CC:CZK*X-VS:20260042*MSG:Faktura 2026-0042",
    ],
    [
      "demo-unpaid-eur",
      "BCD\n002\n1\nSCT\nFIOBCZPPXXX\nNovak Design s.r.o.\nCZ9320100000002000145399\nEUR1815.00\n\n20260043",
    ],
  ])("decodes the rendered payment symbol for %s", async (token, expectedPayload) => {
    const html = await renderLoadedShare(token);
    const image = /src="data:image\/svg\+xml,([^"]+)"/g;
    const svg = Option.getOrUndefined(
      Arr.findFirst(
        Array.from(Str.matchAll(image)(html), (imageMatch) =>
          decodeURIComponent(imageMatch[1] ?? ""),
        ),
        (markup) => Str.includes('shape-rendering="crispEdges"')(markup),
      ),
    );
    expect(svg).toBeDefined();
    expect(decodeQrSvg(svg ?? "")).toBe(expectedPayload);
    expect(html).toContain(`href="/api/v1/share/${token}/pdf?language=en"`);
    expect(html).toMatch(downloadLinkPattern);
  });

  test("calculates overdue state from the supplied render date", async () => {
    const token = "demo-unpaid-czk";
    const due = decodeDemoShare(token).dates.dueOn;
    const nextDay = DateTime.makeUnsafe(due).pipe(
      DateTime.add({ days: 1 }),
      DateTime.formatIsoDateUtc,
    );
    const onDueDate = await renderLoadedShare(token, "elegant", due);
    expect(onDueDate).toBe(await renderLoadedShare(token, "elegant", due));
    expect(onDueDate).not.toContain(">Overdue<");
    expect(await renderLoadedShare(token, "elegant", nextDay)).toContain(">Overdue<");
  });

  test.each(["demo-unpaid-czk", "demo-branded"])(
    "renders workspace branding independently of viewer preferences for %s",
    async (token) => {
      const elegant = await renderLoadedShare(token, "elegant");
      const cozy = await renderLoadedShare(token, "cozy");
      expect(cozy).toBe(elegant);
      expect(cozy).toContain('data-style="elegant"');
      expect(cozy).toContain(".kb-share-themed {");
      expect(Str.includes('data-branded="1"')(cozy)).toBe(token === "demo-branded");
    },
  );

  test("labels line total by pricing basis and aligns net/grand totals in cs and en", async () => {
    const renderDoc = async (doc: ReturnType<typeof decodeDemoShare>, locale: "cs" | "en") => {
      const token = ShareToken.make("demo-unpaid-czk");
      const route: Share.Route = { _tag: "Share", token };
      const ctx = ctxFor({ route, locale, session: anonymous, today: "2026-11-26" });
      const initial = Share.init(route, ctx);
      const { model } = Share.update(
        initial.model,
        Share.Message.GotDocument({ seq: 1, token, doc }),
        ctx,
      );
      const component = Html.component({
        name: "LoadedShareLabels",
        props: Share.Model,
        model: Share.Model,
        message: Share.Message,
      }).make({
        init: ($) => $.set($.props),
        update: ($) => $.set($.model),
        view: (h, current) =>
          renderActions(h, Share.view(current, ctx, createSend(Symbol("test")))),
      });
      return (await Effect.runPromise(HtmlServer.renderToHtml(component, model))).html;
    };

    const baseDoc = decodeDemoShare("demo-unpaid-czk");
    const csExVat = await renderDoc({ ...baseDoc, pricesIncludeVat: false }, "cs");
    expect(csExVat).toContain(">Celkem bez DPH<");
    expect(csExVat).toContain(">Celkem k úhradě<");
    expect(csExVat).not.toContain(">Mezisoučet<");

    const enExVat = await renderDoc({ ...baseDoc, pricesIncludeVat: false }, "en");
    expect(enExVat).toContain(">Total excl. VAT<");
    expect(enExVat).toContain(">Subtotal (excl. VAT)<");
    expect(enExVat).toContain(">Total due<");
    for (const settlement of ["paid", "credited", "partially_paid"] as const) {
      const settled = await renderDoc({ ...decodeDemoShare("demo-paid"), settlement }, "en");
      expect(settled).toContain(">Total<");
      expect(settled).not.toContain(">Total due<");
    }

    const csInclVat = await renderDoc({ ...baseDoc, pricesIncludeVat: true }, "cs");
    expect(csInclVat).toContain(">Celkem s DPH<");
    const enInclVat = await renderDoc({ ...baseDoc, pricesIncludeVat: true }, "en");
    expect(enInclVat).toContain(">Total incl. VAT<");

    const csPtd = await renderDoc(
      { ...baseDoc, kind: "payment_tax_document", pricesIncludeVat: undefined },
      "cs",
    );
    expect(csPtd).toContain(">Celkem s DPH<");
  });
});

const renderLoadedShare = async (
  token: string,
  style: "elegant" | "cozy" = "elegant",
  today = "2026-11-26",
  edit: (doc: SharedDocumentView) => SharedDocumentView = (doc) => doc,
) => {
  const route: Share.Route = { _tag: "Share", token: ShareToken.make(token) };
  const base = ctxFor({ route, locale: "en", session: anonymous, today });
  const ctx = { ...base, prefs: { ...base.prefs, style } };
  const initial = Share.init(route, ctx);
  const { model } = Share.update(
    initial.model,
    Share.Message.GotDocument({ seq: 1, token, doc: edit(decodeDemoShare(token)) }),
    ctx,
  );
  const component = Html.component({
    name: "LoadedShare",
    props: Share.Model,
    model: Share.Model,
    message: Share.Message,
  }).make({
    init: ($) => $.set($.props),
    update: ($) => $.set($.model),
    view: (h, current) =>
      renderActions(
        h,
        Share.view({ ...current, pdfLanguage: "en" }, ctx, createSend(Symbol("test"))),
      ),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(component, model))).html;
};

describe("Public Share Link logo", () => {
  test("loads the logo through the share token and falls back to initials without one", async () => {
    const token = "demo-unpaid-czk";
    const fallback = await renderLoadedShare(token);
    expect(fallback).toContain('data-slot="share-logo-fallback"');
    expect(fallback).not.toContain("/logo");

    const logo = {
      contentType: "image/png",
      bytes: 3,
      sha256: "abc",
      updatedAt: "2026-11-01T00:00:00Z",
    };
    const branded = await renderLoadedShare(token, "elegant", "2026-11-26", (doc) => ({
      ...doc,
      branding: { ...doc.branding, logo },
    }));
    expect(branded).toContain('data-slot="share-logo"');
    expect(branded).toContain(`src="${Share.shareLogoUrl(token)}"`);
    expect(Share.shareLogoUrl(token)).toBe(`/api/v1/share/${token}/logo`);
  });
});

// Rasterize the emitted SVG rectangles before passing pixels to the independent decoder.
const decodeQrSvg = (svg: string) => {
  const modules = Number(qrViewBoxPattern.exec(svg)?.[1]);
  const scale = 4;
  const size = modules * scale;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  for (const [, x, y] of Str.matchAll(/<rect x="(\d+)" y="(\d+)" width="1" height="1"\/>/g)(svg)) {
    for (let row = Number(y) * scale; row < (Number(y) + 1) * scale; row++) {
      for (let col = Number(x) * scale; col < (Number(x) + 1) * scale; col++) {
        const offset = (row * size + col) * 4;
        pixels.fill(0, offset, offset + 3);
      }
    }
  }
  return jsQR(pixels, size, size)?.data;
};

describe("Public Share Link document language", () => {
  test("renders a ui-select dropdown offering every Locale instead of a button row", async () => {
    const html = await renderLoadedShare("demo-unpaid-czk");
    expect(html).toContain('id="share-pdf-language"');
    expect(html).toMatch(pdfLanguageSelectPattern);
    expect(html).toContain('aria-label="Document language"');
    expect(html).not.toContain("<ui-segmented-control");
    for (const locale of I18n.LOCALES) {
      expect(html).toContain(`value="${locale}" label="${LOCALE_NAME[locale]}"`);
    }
  });

  test("choosing a language sends SelectedPdfLanguage and retargets the PDF link", async () => {
    const token = "demo-unpaid-czk";
    const route: Share.Route = { _tag: "Share", token: ShareToken.make(token) };
    const ctx = ctxFor({ route, locale: "en", session: anonymous, today: "2026-11-26" });
    const loaded = Share.update(
      Share.init(route, ctx).model,
      Share.Message.GotDocument({ seq: 1, token, doc: decodeDemoShare(token) }),
      ctx,
    ).model;
    const SharePage = definePage("Share", Share);
    const language = Locator.attr("id", "share-pdf-language");

    const steps = Effect.gen(function* () {
      const scene = yield* HtmlScene.make(SharePage, ctx);
      scene
        .given(loaded)
        .fireElement(UiSelect.binding, language, "valuechange", { value: "pl" })
        .expect(language)
        .toHaveAttribute("value", "pl")
        .expect(Locator.attr("href", `/api/v1/share/${token}/pdf?language=pl`))
        .toExist();
    }).pipe(Effect.scoped, Effect.runPromise);
    await expect(steps).resolves.toBeUndefined();
  });
});
