import { UiError } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useRemote } from "../../runtime/api-runtime";
import { useOverlay } from "../../ui";
import { authErrorText } from "../shared/auth-error-text";
import type { AuthClient, AuthResult, PasskeyView, SessionView } from "../shared/auth-port";
import { useConfirmSignOut } from "../shared/confirm-sign-out";
import { runFeatureEffect } from "../shared/ui-effect";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
  type WriteAdapter,
} from "../shared/use-autosave";
import { confirmsOwnEmail } from "./account-delete-confirm";
import type { AccountTab } from "./account-tab";

const MIN_PASSWORD_LENGTH = 10;

export function useAccountForms({
  auth,
  initialName,
  tab,
  userId,
  userEmail,
}: {
  readonly auth: AuthClient;
  readonly initialName: string;
  readonly tab: AccountTab;
  readonly userId: string | undefined;
  readonly userEmail: string | undefined;
}) {
  const feedback = useAccountFeedback(auth);
  const profile = useAccountProfile(auth, feedback, initialName);
  const passkeys = useAccountPasskeys(auth, feedback);
  const password = useAccountPassword(auth, feedback);
  const sessions = useAccountSessions(auth, feedback);
  const danger = useAccountDanger({ auth, feedback, tab, userId, userEmail });
  return { feedback, profile, passkeys, password, sessions, danger };
}

export function useAccountFeedback(auth: AuthClient) {
  const { text } = useI18n();
  const confirmSignOut = useConfirmSignOut();
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBannerState] = useState<string | null>(null);
  const [reauthRequired, setReauthRequired] = useState(false);
  const setErrorBanner = useCallback((message: string | null) => {
    setErrorBannerState(message);
    setReauthRequired(false);
  }, []);
  const reportError = useCallback(
    (error: UiError) => {
      setErrorBannerState(text(authErrorText(error)));
      setReauthRequired(
        error._tag === "Unauthorized" && error.reason === "reauthentication_required",
      );
    },
    [text],
  );

  const mutation = Effect.fn("Account.mutation")(function* <A>(
    request: () => Promise<AuthResult<A>>,
    onSuccess: (value: A) => void,
    onError: (error: UiError) => void = reportError,
  ) {
    setBusy(true);
    setErrorBanner(null);
    const result = yield* Effect.promise(request);
    setBusy(false);
    if (result._tag === "Ok") onSuccess(result.value);
    else if (result._tag === "Err") onError(result.error);
  });

  const submit = <A>(request: () => Promise<AuthResult<A>>, onSuccess: (value: A) => void) =>
    runFeatureEffect(mutation(request, onSuccess));

  const handleSignOut = () =>
    runFeatureEffect(
      Effect.gen(function* () {
        const confirmed = yield* confirmSignOut();
        if (confirmed === false) return;
        setBusy(true);
        yield* Effect.promise(() => auth.signOut()).pipe(
          Effect.tap(() => Effect.sync(() => navigate({ _tag: "SignIn" }, { replace: true }))),
          Effect.ensuring(Effect.sync(() => setBusy(false))),
        );
      }),
    );

  return {
    busy,
    errorBanner,
    reauthRequired,
    setErrorBanner,
    reportError,
    mutation,
    submit,
    handleSignOut,
  };
}

type AccountFeedback = ReturnType<typeof useAccountFeedback>;

function useAccountProfile(auth: AuthClient, feedback: AccountFeedback, initialName: string) {
  const { t } = useI18n();
  const [name, setNameState] = useState(initialName);
  const nameRef = useRef(name);
  nameRef.current = name;
  const [newEmail, setNewEmail] = useState("");
  const [emailChangeSent, setEmailChangeSent] = useState<string | null>(null);

  const nameAdapter = useMemo<WriteAdapter<string>>(
    () => ({
      write: (trimmed): Effect.Effect<AutosaveAdapterResult> =>
        Effect.gen(function* () {
          const result = yield* Effect.promise(() => auth.updateUser({ name: trimmed }));
          if (result._tag === "Ok") return { _tag: "Confirmed" };
          if (result._tag === "Err") return autosaveOutcomeFromError(result.error);
          return { _tag: "Failed", error: UiError.unexpected() };
        }),
    }),
    [auth],
  );

  const nameAutosave = useAutosave<string>({
    adapter: nameAdapter,
    getPayload: () => Str.trim(nameRef.current),
    validate: () => ({ valid: Str.trim(nameRef.current).length > 0 }),
  });

  const setName = useCallback(
    (next: string) => {
      nameRef.current = next;
      setNameState(next);
      nameAutosave.markDirty("text");
    },
    [nameAutosave],
  );

  const handleChangeEmail = () => {
    const trimmed = Str.trim(newEmail);
    if (!Str.includes("@")(trimmed)) {
      feedback.setErrorBanner(t("issue.form.email_invalid"));
      return;
    }
    return feedback.submit(
      () => auth.changeEmail(trimmed),
      () => {
        setEmailChangeSent(trimmed);
        setNewEmail("");
      },
    );
  };

  return {
    name,
    setName,
    nameAutosave,
    newEmail,
    setNewEmail,
    emailChangeSent,
    handleChangeEmail,
  };
}

function useAuthList<A>(
  load: () => Promise<AuthResult<ReadonlyArray<A>>>,
  feedback: AccountFeedback,
) {
  const [items, setItems] = useState<ReadonlyArray<A> | null>(null);
  const [failed, setFailed] = useState(false);
  const { reportError, setErrorBanner } = feedback;
  const reload = useCallback(
    () =>
      runFeatureEffect(
        Effect.gen(function* () {
          setFailed(false);
          setErrorBanner(null);
          const res = yield* Effect.promise(load);
          if (res._tag === "Ok") {
            setItems(res.value);
          } else if (res._tag === "Err") {
            setFailed(true);
            reportError(res.error);
          }
        }),
      ),
    [load, reportError, setErrorBanner],
  );

  return { items, setItems, failed, reload };
}

function useAccountPasskeys(auth: AuthClient, feedback: AccountFeedback) {
  const { t } = useI18n();
  const overlay = useOverlay();
  const fetchPasskeys = useCallback(() => auth.passkeys(), [auth]);
  const {
    items: passkeys,
    setItems: setPasskeys,
    failed: failedLoad,
    reload: loadPasskeys,
  } = useAuthList(fetchPasskeys, feedback);
  const [newPasskeyName, setNewPasskeyName] = useState("");
  const rename = usePasskeyRenameAutosave(auth, setPasskeys);

  const handleAddPasskey = () => {
    const label = Str.trim(newPasskeyName) || "Passkey";
    return feedback.submit(
      () => auth.passkeyAdd(label),
      (passkey) => {
        setNewPasskeyName("");
        overlay.toast(t("account.security.passkeyAdded"));
        setPasskeys((prev) => [...(prev ?? []), passkey]);
      },
    );
  };

  const handleRemovePasskey = usePasskeyRemoval(auth, feedback, setPasskeys);

  return {
    passkeys,
    failedLoad,
    loadPasskeys,
    newPasskeyName,
    setNewPasskeyName,
    ...rename,
    handleAddPasskey,
    handleRemovePasskey,
  };
}

function usePasskeyRenameAutosave(
  auth: AuthClient,
  setPasskeys: Dispatch<SetStateAction<ReadonlyArray<PasskeyView> | null>>,
) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameTextState] = useState("");
  const renameRef = useRef<{ id: string | null; text: string }>({ id: null, text: "" });
  renameRef.current = { id: renamingId, text: renameText };

  const renameAdapter = useMemo<
    WriteAdapter<{ readonly id: string; readonly name: string } | null>
  >(
    () => ({
      write: (payload, isCurrent): Effect.Effect<AutosaveAdapterResult> =>
        Effect.gen(function* () {
          if (payload === null) return { _tag: "Failed", error: UiError.unexpected() };
          const result = yield* Effect.promise(() => auth.renamePasskey(payload.id, payload.name));
          if (result._tag === "Err") return autosaveOutcomeFromError(result.error);
          if (isCurrent()) setPasskeys((prev) => renamePasskey(prev, payload.id, payload.name));
          return { _tag: "Confirmed" };
        }),
    }),
    [auth, setPasskeys],
  );

  const renameAutosave = useAutosave<{ readonly id: string; readonly name: string } | null>({
    adapter: renameAdapter,
    getPayload: () => {
      const { id, text } = renameRef.current;
      const trimmed = Str.trim(text);
      return id !== null && trimmed.length > 0 ? { id, name: trimmed } : null;
    },
    validate: () => ({
      valid: renameRef.current.id !== null && Str.trim(renameRef.current.text).length > 0,
    }),
  });

  const [pendingClose, setPendingClose] = useState<boolean>(false);

  useEffect(() => {
    if (!pendingClose) return;
    const tag = renameAutosave.state.status._tag;
    if (tag === "Saved" || tag === "Clean") {
      setPendingClose(false);
      setRenamingId(null);
    } else if (tag !== "Dirty" && tag !== "Saving") {
      setPendingClose(false);
    }
  }, [pendingClose, renameAutosave.state.status._tag]);

  const startRename = (pk: PasskeyView) => {
    setPendingClose(false);
    renameRef.current = { id: pk.id, text: pk.name };
    setRenamingId(pk.id);
    setRenameTextState(pk.name);
    renameAutosave.markReloaded();
  };

  const setRenameText = useCallback(
    (next: string) => {
      renameRef.current = { ...renameRef.current, text: next };
      setRenameTextState(next);
      renameAutosave.markDirty("text");
    },
    [renameAutosave],
  );

  const finishRename = useCallback(() => {
    setPendingClose(true);
    renameAutosave.flush();
  }, [renameAutosave]);

  return { renamingId, renameText, setRenameText, renameAutosave, startRename, finishRename };
}

function renamePasskey(passkeys: ReadonlyArray<PasskeyView> | null, id: string, name: string) {
  if (passkeys === null) return null;
  return Arr.map(passkeys, (passkey) => (passkey.id === id ? { ...passkey, name } : passkey));
}

function usePasskeyRemoval(
  auth: AuthClient,
  feedback: AccountFeedback,
  setPasskeys: Dispatch<SetStateAction<ReadonlyArray<PasskeyView> | null>>,
) {
  const { t } = useI18n();
  const overlay = useOverlay();
  return (pk: PasskeyView) =>
    runFeatureEffect(
      Effect.gen(function* () {
        const confirmed = yield* Effect.promise(() =>
          overlay.confirm({
            title: t("account.security.removePasskeyTitle", { name: pk.name }),
            confirmLabel: t("common.action.remove"),
            cancelLabel: t("common.action.cancel"),
            destructive: true,
          }),
        );
        if (!confirmed) return;
        yield* feedback.mutation(
          () => auth.removePasskey(pk.id),
          () =>
            setPasskeys((prev) => (prev === null ? null : Arr.filter(prev, (p) => p.id !== pk.id))),
          (error) => {
            if (error._tag === "Conflict" && error.reason === "illegal_transition") {
              feedback.setErrorBanner(t("account.security.lastMethod"));
            } else {
              feedback.reportError(error);
            }
          },
        );
      }),
    );
}

function useAccountPassword(auth: AuthClient, feedback: AccountFeedback) {
  const { t } = useI18n();
  const overlay = useOverlay();
  const [currentPassword, setCurrentPassword] = useState("");
  const [nextPassword, setNextPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(true);

  const handleChangePassword = () => {
    if (nextPassword.length < MIN_PASSWORD_LENGTH) {
      feedback.setErrorBanner(t("issue.form.password_too_short", { min: MIN_PASSWORD_LENGTH }));
      return;
    }
    if (nextPassword !== confirmPassword) {
      feedback.setErrorBanner(t("issue.form.password_mismatch"));
      return;
    }
    return feedback.submit(
      () => auth.changePassword(currentPassword, nextPassword, revokeOthers),
      () => {
        setCurrentPassword("");
        setNextPassword("");
        setConfirmPassword("");
        overlay.toast(t("account.security.passwordChanged"));
      },
    );
  };

  return {
    currentPassword,
    setCurrentPassword,
    nextPassword,
    setNextPassword,
    confirmPassword,
    setConfirmPassword,
    revokeOthers,
    setRevokeOthers,
    handleChangePassword,
  };
}

function useAccountSessions(auth: AuthClient, feedback: AccountFeedback) {
  const { t } = useI18n();
  const overlay = useOverlay();
  const fetchSessions = useCallback(() => auth.sessions(), [auth]);
  const {
    items: sessions,
    setItems: setSessions,
    failed: failedLoad,
    reload: loadSessions,
  } = useAuthList(fetchSessions, feedback);

  const handleRevokeSession = (id: string) =>
    feedback.submit(
      () => auth.revokeSession(id),
      () => {
        setSessions((prev) => filterSessions(prev, id));
        overlay.toast(t("common.state.saved"));
      },
    );

  return { sessions, failedLoad, loadSessions, handleRevokeSession };
}

function filterSessions(sessions: ReadonlyArray<SessionView> | null, id: string) {
  if (sessions === null) return null;
  if (id === "others") return Arr.filter(sessions, (s) => s.current);
  return Arr.filter(sessions, (s) => s.id !== id);
}

export function useAccountDanger({
  auth,
  feedback,
  tab,
  userId,
  userEmail,
}: {
  readonly auth: AuthClient;
  readonly feedback: AccountFeedback;
  readonly tab: AccountTab;
  readonly userId: string | undefined;
  readonly userEmail: string | undefined;
}) {
  const { t } = useI18n();
  const workspaces = useRemote(
    useMemo(
      () =>
        tab === "danger" && userId !== undefined
          ? (api: OnlineClient) => api.myWorkspaces.listMine()
          : null,
      [tab, userId],
    ),
  );
  const [deleteEmail, setDeleteEmail] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const confirmed = confirmsOwnEmail(userEmail, deleteEmail);

  const handleDeleteAccount = () => {
    if (!confirmed) {
      feedback.setErrorBanner(t("issue.form.confirmation_mismatch"));
      return;
    }
    return feedback.submit(
      () => auth.deleteAccount(deletePassword.length > 0 ? { password: deletePassword } : {}),
      () => navigate({ _tag: "SignIn" }, { replace: true }),
    );
  };

  return {
    workspaces,
    deleteEmail,
    setDeleteEmail,
    deletePassword,
    setDeletePassword,
    expectedEmail: userEmail ?? "",
    confirmed,
    handleDeleteAccount,
  };
}
