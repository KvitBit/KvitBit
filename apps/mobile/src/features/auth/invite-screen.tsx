import { type InvitationPeek, InvitationToken } from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import { enumText } from "@kvitbit/ui-port/i18n";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { useMemo, useState } from "react";
import type { I18n } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { hrefOf, navigate } from "../../navigation/routes";
import { useViewerPreferences } from "../../preferences/viewer-preferences-context";
import { type ApiRunner, useApi, useRemote } from "../../runtime/api-runtime";
import { useSession } from "../../session/session-provider";
import {
  Banner,
  Button,
  Card,
  EmptyState,
  InvitationSkeleton,
  RemoteView,
  Screen,
  Text,
} from "../../ui";
import type { AuthClient } from "../shared/auth-port";
import { runFeatureEffect } from "../shared/ui-effect";
import { useAuthClient } from "../shared/use-auth-client";

export function InviteScreen(props: { readonly token: string; readonly authClient?: AuthClient }) {
  const i18n = useI18n();
  const session = useSession();
  const api = useApi();
  const { saveLastWorkspace } = useViewerPreferences();
  const contextAuth = useAuthClient();
  const auth = props.authClient ?? contextAuth;

  const token = Schema.decodeOption(InvitationToken)(props.token).pipe(Option.getOrNull);
  const invitation = useRemote(
    useMemo(
      () =>
        token === null
          ? null
          : (client: OnlineClient) => client.invitations.peek({ params: { token } }),
      [token],
    ),
  );

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (token === null) {
    const title = i18n.t("invitation.landing.notFound");
    return (
      <Screen title={title} maxWidth="narrow">
        {invitationSignInState(title, i18n.t("common.action.goHome"))}
      </Screen>
    );
  }

  const signedInEmail = session.state.status === "signed-in" ? session.state.user.email : null;
  return (
    <Screen title={i18n.t("app.name")} maxWidth="narrow">
      <RemoteView
        state={invitation.state}
        onRetry={invitation.reload}
        loading={<InvitationSkeleton label={i18n.t("common.state.loading")} />}
      >
        {(peek) =>
          renderInvitation(peek, i18n, {
            rawToken: props.token,
            signedInEmail,
            busy,
            actionError,
            onAccept: () => {
              runFeatureEffect(
                acceptInvitation(api, token, {
                  setBusy,
                  setActionError,
                  saveLastWorkspace,
                  text: i18n.text,
                }),
              );
            },
            onSignOut: () => signOutForInvitation(auth, setBusy),
          })
        }
      </RemoteView>
    </Screen>
  );
}

function signOutForInvitation(auth: AuthClient, setBusy: (busy: boolean) => void) {
  runFeatureEffect(
    Effect.gen(function* () {
      setBusy(true);
      yield* Effect.promise(() => auth.signOut());
      setBusy(false);
    }),
  );
}

interface InvitationView {
  readonly rawToken: string;
  readonly signedInEmail: string | null;
  readonly busy: boolean;
  readonly actionError: string | null;
  readonly onAccept: () => void;
  readonly onSignOut: () => void;
}

function renderInvitation(peek: InvitationPeek, i18n: I18n, view: InvitationView) {
  const { t, text } = i18n;
  if (peek.status === "expired") return <EmptyState title={t("invitation.landing.expired")} />;
  if (peek.status === "revoked") return <EmptyState title={t("invitation.landing.revoked")} />;
  if (peek.status === "accepted") {
    return invitationSignInState(t("invitation.landing.accepted"), t("invitation.landing.open"));
  }

  const role = text(enumText({ name: "role", value: peek.role }));
  return (
    <Card>
      <Text variant="titleLarge">
        {t("invitation.landing.title", { workspace: peek.workspaceName })}
      </Text>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("invitation.landing.body", {
          inviter: peek.inviterName,
          workspace: peek.workspaceName,
          role,
        })}
      </Text>

      {view.actionError !== null && <Banner tone="error" text={view.actionError} />}

      {renderInvitationActions(peek.email, t, view)}
    </Card>
  );
}

function invitationSignInState(title: string, label: string) {
  return (
    <EmptyState
      title={title}
      action={{ label, onPress: () => navigate({ _tag: "SignIn" }, { replace: true }) }}
    />
  );
}

function renderInvitationActions(email: string, t: I18n["t"], view: InvitationView) {
  if (view.signedInEmail === null) {
    const token = view.rawToken;
    return (
      <>
        <Button
          label={t("invitation.landing.signUpToAccept")}
          onPress={() => navigate({ _tag: "SignUp", invitation: token })}
          testID="invite-signup"
        />
        <Button
          kind="tonal"
          label={t("invitation.landing.signInToAccept")}
          onPress={() =>
            navigate({ _tag: "SignIn", returnTo: hrefOf({ _tag: "Invitation", token }) })
          }
          testID="invite-signin"
        />
      </>
    );
  }

  if (Str.toLowerCase(view.signedInEmail) === Str.toLowerCase(email)) {
    return (
      <Button
        label={t("invitation.landing.accept")}
        onPress={view.onAccept}
        busy={view.busy}
        testID="invite-accept"
      />
    );
  }
  return (
    <>
      <Banner tone="warning" text={t("invitation.landing.wrongAccount", { email })} />
      <Button
        kind="tonal"
        label={t("common.action.signOut")}
        onPress={view.onSignOut}
        busy={view.busy}
        testID="invite-signout"
      />
    </>
  );
}

const acceptInvitation = Effect.fn("InviteScreen.acceptInvitation")(function* (
  api: ApiRunner,
  token: InvitationToken,
  view: {
    readonly setBusy: (busy: boolean) => void;
    readonly setActionError: (error: string | null) => void;
    readonly saveLastWorkspace: (slug: string) => Promise<void>;
    readonly text: I18n["text"];
  },
) {
  view.setBusy(true);
  view.setActionError(null);
  const result = yield* Effect.promise(() =>
    api.run((client) => client.invitations.accept({ params: { token } })),
  );
  view.setBusy(false);
  if (result._tag === "Ok") {
    yield* Effect.promise(() => view.saveLastWorkspace(result.value.slug));
    navigate({ _tag: "Dashboard", ws: result.value.slug }, { replace: true });
    return;
  }
  view.setActionError(view.text(describeError(result.error).text));
});
