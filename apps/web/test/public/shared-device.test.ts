import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { InvitationPeek } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { SHARED_DEVICE_HEADER } from "../../src/app/api";
import type { PageCommand } from "../../src/app/commands";
import { routes as publicDemoRoutes } from "../../src/demo/public";
import { match } from "../../src/demo/router";
import * as Auth from "../../src/page/public/auth.etsx";
import * as Invitation from "../../src/page/public/invitation.etsx";
import { anonymous, ctxFor } from "../support";
import { testRunApi } from "../support/local-store";
import { mockWire } from "./wire";

const KEY = "kvitbit.shared-device";
const IDENTIFYING = /@|\d/;
const isNamedOperation = Schema.is(Schema.Struct({ name: Schema.String }));

const operationName = (command: PageCommand<Auth.Message>) =>
  command._tag === "Effect" && isNamedOperation(command.args) ? command.args.name : command.name;

const commandNamed = (
  commands: ReadonlyArray<PageCommand<Auth.Message>> | undefined,
  name: string,
) => {
  const found = Arr.findFirst(commands ?? [], (command) => operationName(command) === name);
  if (Option.isNone(found) || found.value._tag !== "Effect") throw new Error(`Missing ${name}`);
  return found.value;
};

const runWith = (command: PageCommand<Auth.Message>, store: Partial<LocalStoreService> = {}) => {
  if (command._tag !== "Effect") throw new Error("Expected a page effect command");
  return Effect.runPromise(
    command.effect.pipe(
      Effect.provide(testRunApi({ store })),
      Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
    ),
  );
};

/** Every request header `x-kvitbit-shared-device` the command sent, in order. */
const headersSent = async (command: PageCommand<Auth.Message>, respond: () => Response) => {
  const seen: Array<string | null> = [];
  const wire = mockWire((request) => {
    seen.push(request.headers.get(SHARED_DEVICE_HEADER));
    return respond();
  });
  try {
    await runWith(command);
  } finally {
    wire.mockRestore();
  }
  return seen;
};

const signIn = { _tag: "SignIn" } as const;
const signUp = { _tag: "SignUp" } as const;
const ctxOf = (route: Auth.Route) => ctxFor({ route, locale: "en", session: anonymous });

const ready = (route: Auth.Route, sharedDevice: boolean): Auth.Model => {
  const ctx = ctxOf(route);
  const solved = Auth.update(
    Auth.init(route, ctx).model,
    Auth.Message.GotBotProof({ seq: 1, status: "solved", header: "proof", reason: null }),
    ctx,
  ).model;
  return Auth.update(solved, Auth.Message.ToggledSharedDevice({ checked: sharedDevice }), ctx)
    .model;
};

const ok = () => Response.json({ status: true });

describe("shared-device sign-in header", () => {
  const flows: ReadonlyArray<{
    readonly name: string;
    readonly start: (sharedDevice: boolean) => PageCommand<Auth.Message>;
  }> = [
    {
      name: "email and password sign-in",
      start: (shared) => {
        const ctx = ctxOf(signIn);
        let model = ready(signIn, shared);
        model = Auth.update(model, Auth.Message.ChangedEmail({ value: "a@b.cz" }), ctx).model;
        model = Auth.update(model, Auth.Message.ChangedPassword({ value: "pw" }), ctx).model;
        return commandNamed(
          Auth.update(model, Auth.Message.SubmittedSignIn(), ctx).commands,
          "AuthPost",
        );
      },
    },
    {
      name: "magic-link request",
      start: (shared) => {
        const ctx = ctxOf(signIn);
        let model = ready(signIn, shared);
        model = Auth.update(model, Auth.Message.ChangedEmail({ value: "a@b.cz" }), ctx).model;
        model = { ...model, signInMethod: "magic_link" };
        return commandNamed(
          Auth.update(model, Auth.Message.SubmittedSignIn(), ctx).commands,
          "AuthPost",
        );
      },
    },
    {
      name: "sign-up",
      start: (shared) => {
        const ctx = ctxOf(signUp);
        let model = ready(signUp, shared);
        model = Auth.update(model, Auth.Message.ChangedEmail({ value: "a@b.cz" }), ctx).model;
        model = Auth.update(
          model,
          Auth.Message.ChangedPassword({ value: "long-password" }),
          ctx,
        ).model;
        model = Auth.update(model, Auth.Message.ToggledTerms({ checked: true }), ctx).model;
        return commandNamed(
          Auth.update(model, Auth.Message.SubmittedSignUp(), ctx).commands,
          "AuthPost",
        );
      },
    },
  ];

  test.each(flows)("$name sends the header only when the box is checked", async ({ start }) => {
    expect(await headersSent(start(true), ok)).toEqual(["1"]);
    expect(await headersSent(start(false), ok)).toEqual([null]);
  });

  test("social sign-in start sends the header only when the box is checked", async () => {
    const started = (shared: boolean) => {
      const ctx = ctxOf(signIn);
      const model = { ...ready(signIn, shared), oauthProviders: ["google" as const] };
      const command = commandNamed(
        Auth.update(model, Auth.Message.ClickedOAuth({ provider: "google" }), ctx).commands,
        "Auth.StartOAuth",
      );
      // A refused redirect target keeps the test on this page.
      return headersSent(command, () =>
        Response.json({ url: "https://example.test/elsewhere", redirect: true }),
      );
    };
    expect(await started(true)).toEqual(["1"]);
    expect(await started(false)).toEqual([null]);
  });

  test("passkey sign-in sends the header on both the options and verify requests", async () => {
    class AssertionFixture {
      readonly authenticatorData = Uint8Array.of(1).buffer;
      readonly clientDataJSON = Uint8Array.of(2).buffer;
      readonly signature = Uint8Array.of(3).buffer;
      readonly userHandle = null;
    }
    class CredentialFixture {
      readonly id = "AQ";
      readonly rawId = Uint8Array.of(1).buffer;
      readonly type = "public-key";
      readonly authenticatorAttachment = null;
      readonly response = new AssertionFixture();
    }
    const saved = {
      constructor: Object.getOwnPropertyDescriptor(globalThis, "PublicKeyCredential"),
      assertion: Object.getOwnPropertyDescriptor(globalThis, "AuthenticatorAssertionResponse"),
      credentials: Object.getOwnPropertyDescriptor(navigator, "credentials"),
    };
    Object.defineProperty(globalThis, "PublicKeyCredential", {
      configurable: true,
      value: CredentialFixture,
    });
    Object.defineProperty(globalThis, "AuthenticatorAssertionResponse", {
      configurable: true,
      value: AssertionFixture,
    });
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { get: () => Promise.resolve(new CredentialFixture()) },
    });
    const restore = (
      target: typeof globalThis | Navigator,
      name: string,
      previous: PropertyDescriptor | undefined,
    ) =>
      previous === undefined
        ? Reflect.deleteProperty(target, name)
        : Object.defineProperty(target, name, previous);
    try {
      const started = (shared: boolean) => {
        const ctx = ctxOf(signIn);
        const command = commandNamed(
          Auth.update(ready(signIn, shared), Auth.Message.ClickedPasskeySignIn(), ctx).commands,
          "AuthPasskey",
        );
        return headersSent(command, () => Response.json({ challenge: "AQID", session: {} }));
      };
      expect(await started(true)).toEqual(["1", "1"]);
      expect(await started(false)).toEqual([null, null]);
    } finally {
      restore(navigator, "credentials", saved.credentials);
      restore(globalThis, "AuthenticatorAssertionResponse", saved.assertion);
      restore(globalThis, "PublicKeyCredential", saved.constructor);
    }
  });

  test("requests that start no sign-in never send it", async () => {
    const route = { _tag: "ResetPassword" } as const;
    const ctx = ctxOf(route);
    let model: Auth.Model = { ...Auth.init(route, ctx).model, sharedDevice: true };
    model = Auth.update(
      model,
      Auth.Message.GotBotProof({ seq: model.botSeq, status: "solved", header: "p", reason: null }),
      ctx,
    ).model;
    model = Auth.update(model, Auth.Message.ChangedEmail({ value: "a@b.cz" }), ctx).model;
    const command = commandNamed(
      Auth.update(model, Auth.Message.SubmittedResetRequest(), ctx).commands,
      "AuthPost",
    );
    expect(await headersSent(command, ok)).toEqual([null]);
  });
});

describe("shared-device choice and the unsynced warning", () => {
  const memoryKeyValue = (initial: ReadonlyArray<readonly [string, string]>) => {
    const entries = new Map(initial);
    const keyValue: LocalStoreService["keyValue"] = {
      localPresence: (key) => Effect.sync(() => Option.some(entries.has(`local:${key}`))),
      get: (area, key) => Effect.sync(() => Option.fromNullishOr(entries.get(`${area}:${key}`))),
      set: (area, key, value) =>
        Effect.sync(() => {
          entries.set(`${area}:${key}`, value);
        }),
      remove: (area, key) =>
        Effect.sync(() => {
          entries.delete(`${area}:${key}`);
        }),
    };
    return { entries, keyValue };
  };

  test("sign-in and sign-up read the remembered choice and the device's unsynced state", async () => {
    const loaded = await Promise.all(
      Arr.map([signIn, signUp], (route) => {
        const { keyValue } = memoryKeyValue([[`local:${KEY}`, "1"]]);
        const init = Auth.init(route, ctxOf(route));
        expect(init.model.sharedDevice).toBeNull();
        const store = { keyValue, deviceUnsynced: Effect.succeed(true) };
        return Promise.all([
          runWith(commandNamed(init.commands, "Auth.SharedDevice"), store),
          runWith(commandNamed(init.commands, "Auth.DeviceUnsynced"), store),
        ]);
      }),
    );
    for (const pair of loaded) {
      expect(pair).toEqual([
        Auth.Message.GotSharedDevice({ sharedDevice: true }),
        Auth.Message.GotDeviceUnsynced({ deviceUnsynced: true }),
      ]);
    }
    const { keyValue } = memoryKeyValue([]);
    const init = Auth.init(signIn, ctxOf(signIn));
    expect(await runWith(commandNamed(init.commands, "Auth.SharedDevice"), { keyValue })).toEqual(
      Auth.Message.GotSharedDevice({ sharedDevice: false }),
    );
  });

  test("a choice made before the remembered one loads wins", () => {
    const ctx = ctxOf(signIn);
    const chosen = ready(signIn, false);
    const loaded = Auth.update(
      chosen,
      Auth.Message.GotSharedDevice({ sharedDevice: true }),
      ctx,
    ).model;
    expect(loaded.sharedDevice).toBe(false);
  });

  test("no sign-in starts until the remembered choice has loaded", () => {
    const ctx = ctxOf(signIn);
    const solved = Auth.update(
      Auth.init(signIn, ctx).model,
      Auth.Message.GotBotProof({ seq: 1, status: "solved", header: "proof", reason: null }),
      ctx,
    ).model;
    const pending: Auth.Model = {
      ...solved,
      email: "a@b.cz",
      password: "pw",
      oauthProviders: ["google"],
    };
    expect(pending.sharedDevice).toBeNull();
    for (const message of [
      Auth.Message.SubmittedSignIn(),
      Auth.Message.ClickedPasskeySignIn(),
      Auth.Message.ClickedOAuth({ provider: "google" }),
    ]) {
      expect(Auth.update(pending, message, ctx).commands ?? []).toEqual([]);
    }
    const loaded = Auth.update(
      pending,
      Auth.Message.GotSharedDevice({ sharedDevice: false }),
      ctx,
    ).model;
    expect(Auth.update(loaded, Auth.Message.SubmittedSignIn(), ctx).commands).toHaveLength(1);
  });

  test("toggling the box remembers it device-wide, and unchecking forgets it", async () => {
    const ctx = ctxOf(signIn);
    const { entries, keyValue } = memoryKeyValue([]);
    const base = Auth.init(signIn, ctx).model;
    const checked = Auth.update(base, Auth.Message.ToggledSharedDevice({ checked: true }), ctx);
    expect(checked.model.sharedDevice).toBe(true);
    await runWith(commandNamed(checked.commands, "Auth.RememberSharedDevice"), { keyValue });
    expect([...entries]).toEqual([[`local:${KEY}`, "1"]]);
    const unchecked = Auth.update(
      checked.model,
      Auth.Message.ToggledSharedDevice({ checked: false }),
      ctx,
    );
    await runWith(commandNamed(unchecked.commands, "Auth.RememberSharedDevice"), { keyValue });
    expect([...entries]).toEqual([]);
  });

  const render = async (model: Auth.Model, route: Auth.Route) => {
    const component = Html.component({
      name: "SharedDeviceHarness",
      props: Schema.Null,
      model: Schema.Null,
      message: Schema.Null,
    }).make({
      init: ($) => $.set(null),
      update: ($) => $.set(null),
      view: (h) => renderActions(h, Auth.view(model, ctxOf(route), createSend(Symbol("test")))),
    });
    return (await Effect.runPromise(HtmlServer.renderToHtml(component, null))).html;
  };

  const WARNING =
    "This browser has unsynced changes. Sign in with the same account to send them; another account deletes them.";

  test.each([signIn, signUp])(
    "the warning shows only while some outbox waits (%j)",
    async (route) => {
      const base = {
        ...Auth.init(route, ctxOf(route)).model,
        email: "owner@example.com",
      };
      const without = await render({ ...base, deviceUnsynced: false }, route);
      expect(without).not.toContain(WARNING);
      const withWarning = await render({ ...base, deviceUnsynced: true }, route);
      expect(withWarning).toContain(WARNING);
      // The banner's own text names no account, email, workspace or count.
      expect(WARNING).not.toMatch(IDENTIFYING);
    },
  );

  test.each([signIn, signUp])(
    "the box renders with its helper text and state (%j)",
    async (route) => {
      const base = Auth.init(route, ctxOf(route)).model;
      const id =
        route._tag === "SignIn" ? "auth-signin-shared-device" : "auth-signup-shared-device";
      const unchecked = await render(base, route);
      expect(unchecked).toContain("This is a shared device");
      expect(unchecked).toContain(
        "No data is kept for offline use, and you're signed out when the browser closes.",
      );
      expect(unchecked).toContain(`aria-describedby="${id}-hint"`);
      expect(unchecked).toMatch(
        new RegExp(`id="${id}"[^>]*aria-checked="false"|aria-checked="false"[^>]*id="${id}"`),
      );
      const checked = await render({ ...base, sharedDevice: true }, route);
      expect(checked).toMatch(
        new RegExp(`id="${id}"[^>]*aria-checked="true"|aria-checked="true"[^>]*id="${id}"`),
      );
    },
  );
});

describe("sign-ins that finish elsewhere", () => {
  const remembered = (value: boolean) => {
    const entries = new Map(value ? [[`local:${KEY}`, "1"]] : []);
    const keyValue: LocalStoreService["keyValue"] = {
      localPresence: (key) => Effect.sync(() => Option.some(entries.has(`local:${key}`))),
      get: (area, key) => Effect.sync(() => Option.fromNullishOr(entries.get(`${area}:${key}`))),
      set: () => Effect.void,
      remove: () => Effect.void,
    };
    return { keyValue };
  };

  const headersWith = async (
    command: PageCommand<Auth.Message>,
    store: Partial<LocalStoreService>,
  ) => {
    const seen: Array<string | null> = [];
    const wire = mockWire((request) => {
      seen.push(request.headers.get(SHARED_DEVICE_HEADER));
      return ok();
    });
    try {
      await runWith(command, store);
    } finally {
      wire.mockRestore();
    }
    return seen;
  };

  test("a magic-link verify carries the device's remembered choice; email verify does not", async () => {
    const verify = (kind: "magic" | "verify") => {
      const route: Auth.Route = { _tag: "AuthLink", kind, token: "t" };
      return commandNamed(Auth.init(route, ctxOf(route)).commands, "AuthGet");
    };
    expect(await headersWith(verify("magic"), remembered(true))).toEqual(["1"]);
    expect(await headersWith(verify("magic"), remembered(false))).toEqual([null]);
    expect(await headersWith(verify("verify"), remembered(true))).toEqual([null]);
  });

  test("a password reset, which signs the user in, carries the remembered choice", async () => {
    const route = { _tag: "ResetPassword", token: "reset-token" } as const;
    const ctx = ctxOf(route);
    let model = Auth.init(route, ctx).model;
    model = Auth.update(model, Auth.Message.ChangedPassword({ value: "long-password" }), ctx).model;
    model = Auth.update(
      model,
      Auth.Message.ChangedConfirmPassword({ value: "long-password" }),
      ctx,
    ).model;
    const command = commandNamed(
      Auth.update(model, Auth.Message.SubmittedResetConfirm(), ctx).commands,
      "AuthPost",
    );
    expect(await headersWith(command, remembered(true))).toEqual(["1"]);
    expect(await headersWith(command, remembered(false))).toEqual([null]);
  });

  test("an invitation sign-up hands over to the invitation page instead of accepting here", () => {
    const route = { _tag: "SignUp", invitation: "inv-1" } as const;
    const ctx = ctxOf(route);
    const submitting = { ...Auth.init(route, ctx).model, submitting: true, submitSeq: 3 };
    const done = Auth.update(
      submitting,
      Auth.Message.CompletedSubmit({ seq: 3, action: "sign_up", sessionEstablished: true }),
      ctx,
    );
    expect(done.commands ?? []).toEqual([]);
    expect(done.model.submitting).toBe(false);
    expect(done.outMessage).toMatchObject({
      _tag: "ReloadSession",
      destination: { _tag: "Path", path: "/invite/inv-1?accept=1", replace: true },
    });
  });
});

describe("invitation page: shared device", () => {
  const route: Invitation.Route = { _tag: "Invitation", token: "demo-pending" };
  const ctx = ctxFor({ route, locale: "en", session: anonymous });
  const found = match(publicDemoRoutes, "GET", "/api/v1/invitations/demo-pending");
  if (found === undefined) throw new Error("missing demo invitation");
  const peek = Effect.runSync(
    Schema.decodeUnknownEffect(InvitationPeek)(
      found.route.respond({
        method: "GET",
        path: "/api/v1/invitations/demo-pending",
        params: found.params,
        query: new URLSearchParams(),
        body: null,
      }),
    ),
  );
  const pending = (): Invitation.Model => {
    let model = Invitation.init(route, ctx).model;
    model = Invitation.update(
      model,
      Invitation.Message.GotOAuthConfig({ providers: ["google"], callbackError: null }),
      ctx,
    ).model;
    return Invitation.update(model, Invitation.Message.GotPeek({ seq: 1, peek }), ctx).model;
  };

  test("the social start waits for the choice, then sends the header only when checked", async () => {
    const held = Invitation.update(
      pending(),
      Invitation.Message.ClickedOAuth({ provider: "google" }),
      ctx,
    );
    expect(held.commands ?? []).toEqual([]);
    const start = (shared: boolean) => {
      const chosen = Invitation.update(
        pending(),
        Invitation.Message.ToggledSharedDevice({ checked: shared }),
        ctx,
      ).model;
      const [command] =
        Invitation.update(chosen, Invitation.Message.ClickedOAuth({ provider: "google" }), ctx)
          .commands ?? [];
      if (command === undefined) throw new Error("Expected the OAuth start");
      const seen: Array<string | null> = [];
      const wire = mockWire((request) => {
        seen.push(request.headers.get(SHARED_DEVICE_HEADER));
        return Response.json({ url: "https://example.test/elsewhere", redirect: true });
      });
      return Effect.runPromise(
        command._tag === "Effect"
          ? command.effect.pipe(
              Effect.provide(testRunApi()),
              Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
            )
          : Effect.die("Expected a page effect command"),
      ).then(
        () => {
          wire.mockRestore();
          return seen;
        },
        (error) => {
          wire.mockRestore();
          throw error;
        },
      );
    };
    expect(await start(true)).toEqual(["1"]);
    expect(await start(false)).toEqual([null]);
  });

  test("an anonymous visitor sees the box and, while some outbox waits, the warning", async () => {
    const render = async (model: Invitation.Model) => {
      const component = Html.component({
        name: "InvitationSharedDeviceHarness",
        props: Schema.Null,
        model: Schema.Null,
        message: Schema.Null,
      }).make({
        init: ($) => $.set(null),
        update: ($) => $.set(null),
        view: (h) => renderActions(h, Invitation.view(model, ctx, createSend(Symbol("test")))),
      });
      return (await Effect.runPromise(HtmlServer.renderToHtml(component, null))).html;
    };
    const quiet = await render({ ...pending(), sharedDevice: false });
    expect(quiet).toContain("This is a shared device");
    expect(quiet).not.toContain("This browser has unsynced changes.");
    const warned = await render({ ...pending(), sharedDevice: false, deviceUnsynced: true });
    expect(warned).toContain("This browser has unsynced changes.");
  });
});
