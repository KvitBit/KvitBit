import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import { idempotencyHeaders, UiError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import * as MutableRef from "effect/MutableRef";
import { apiOrigin } from "../../config/env";
import type { Transfer } from "../../platform/transfer";
import type { ApiCredentials, ApiRunner } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { type AuthFetch, makeAuthFetch } from "../../session/auth-http";
import { readSessionUser } from "../../session/session-user";
import { tokenStore } from "../../session/token-store";
import { runFeatureEffect } from "../shared/ui-effect";
import { type CaptureAccess, type CaptureNetwork, mayCapture } from "./capture-queue";
import { captureQueue } from "./capture-queue-instance";
import { decodeExpenseDetail } from "./model";

export interface BackgroundDrainOutcome {
  readonly status: "ok" | "offline" | "signed_out" | "account_changed" | "error";
  readonly drainedWorkspaces: number;
  readonly completedCount: number;
}

export interface BackgroundDrainDeps {
  readonly origin?: string;
  readonly usesBearer?: boolean;
  readonly readToken?: () => Promise<string | null>;
  readonly authFetch?: (origin: string, getToken: () => string | null) => AuthFetch;
  readonly createApi?: (
    origin: string,
    token: string | null,
    userId: string,
  ) => ApiRunner & { readonly dispose: () => Promise<void> };
  readonly createTransfer?: (origin: string, token: string | null) => Pick<Transfer, "upload">;
  readonly isOnline?: () => Promise<boolean>;
  readonly queue?: Pick<typeof captureQueue, "drain">;
}

const defaultIsOnline = Effect.fn("BackgroundCapture.isOnline")(
  function* () {
    const { getNetworkStateAsync } = yield* fromMobilePromise(() => import("expo-network"));
    const state = yield* fromMobilePromise(getNetworkStateAsync);
    return state.isConnected !== false && state.isInternetReachable !== false;
  },
  Effect.orElseSucceed(() => true),
);

type ReadToken = NonNullable<BackgroundDrainDeps["readToken"]>;
type BackgroundError = Effect.Error<ReturnType<typeof fromMobilePromise>>;
type OnlineCheck = () => Effect.Effect<boolean, BackgroundError>;
type CaptureQueue = NonNullable<BackgroundDrainDeps["queue"]>;
type CaptureTransfer = Pick<Transfer, "upload">;

const readStoredToken = () => tokenStore.read();
const onlineCheck = (check?: BackgroundDrainDeps["isOnline"]): OnlineCheck =>
  check === undefined ? defaultIsOnline : () => fromMobilePromise(check);

const noWork = (status: BackgroundDrainOutcome["status"]): BackgroundDrainOutcome => ({
  status,
  drainedWorkspaces: 0,
  completedCount: 0,
});

const readBackgroundSession = Effect.fn("BackgroundCapture.readSession")(function* (
  origin: string,
  makeAuth: NonNullable<BackgroundDrainDeps["authFetch"]>,
  usesBearer: boolean,
  readToken: ReadToken,
) {
  const token = usesBearer
    ? yield* fromMobilePromise(readToken).pipe(Effect.orElseSucceed(() => null))
    : null;
  if (usesBearer && token === null) {
    return { status: "signed_out" } as const;
  }

  const auth = makeAuth(origin, () => token);
  const sessionResponse = yield* fromMobilePromise(() => auth("/get-session")).pipe(
    Effect.orElseSucceed(() => null),
  );
  if (sessionResponse === null) {
    return { status: "offline" } as const;
  }
  const user = sessionResponse.ok ? readSessionUser(sessionResponse.body) : null;
  if (user === null) {
    return { status: "signed_out" } as const;
  }
  const authorization = makeAuthorization(usesBearer, readToken, token);
  if (!(yield* authorization.verify())) return { status: "account_changed" } as const;
  return { status: "ok", user, token, authorization } as const;
});

function makeAuthorization(usesBearer: boolean, readToken: ReadToken, token: string | null) {
  const authorization = MutableRef.make(true);
  const isCurrent = () => MutableRef.get(authorization);
  const verify = Effect.fn("BackgroundCapture.verifyBearer")(function* () {
    if (!isCurrent()) return false;
    if (!usesBearer) return true;
    const current = yield* fromMobilePromise(readToken).pipe(Effect.orElseSucceed(() => null));
    if (current !== token) {
      MutableRef.set(authorization, false);
      return false;
    }
    return true;
  });
  return { isCurrent, verify };
}

type BackgroundAuthorization = ReturnType<typeof makeAuthorization>;

const recordExpense = Effect.fn("BackgroundCapture.recordExpense")(function* (
  api: ApiRunner,
  authorization: BackgroundAuthorization,
  ...[scope, key, payload]: Parameters<CaptureNetwork["record"]>
) {
  if (!(yield* authorization.verify())) return { _tag: "Err", error: UiError.offline } as const;
  const response = yield* fromMobilePromise(() =>
    api.store((store) =>
      store.recordForCapture({
        params: { workspaceId: scope.workspaceId },
        headers: idempotencyHeaders(key),
        payload,
      }),
    ),
  );
  if (response._tag === "Err") return response;
  const expense = decodeExpenseDetail(response.value);
  return expense === null
    ? ({ _tag: "Err", error: UiError.unexpected(200) } as const)
    : ({ _tag: "Ok", value: expense.id } as const);
});

const uploadReceipt = Effect.fn("BackgroundCapture.uploadReceipt")(function* (
  transfer: CaptureTransfer,
  authorization: BackgroundAuthorization,
  request: Parameters<CaptureNetwork["upload"]>[0],
) {
  if (!(yield* authorization.verify())) return { _tag: "Err", error: UiError.offline } as const;
  return yield* fromMobilePromise(() => transfer.upload(request));
});

function makeNetwork(
  api: ApiRunner,
  transfer: CaptureTransfer,
  authorization: BackgroundAuthorization,
  isOnline: OnlineCheck,
): CaptureNetwork {
  return {
    isOnline: () => runFeatureEffect(isOnline()),
    record: (...request) => runFeatureEffect(recordExpense(api, authorization, ...request)),
    upload: (request) => runFeatureEffect(uploadReceipt(transfer, authorization, request)),
  };
}

function captureAccess(
  principalId: string,
  workspace: WorkspaceSummary,
  authorization: BackgroundAuthorization,
): CaptureAccess {
  return {
    scope: { principalId, workspaceId: workspace.id, workspaceSlug: workspace.slug },
    canWrite: () => authorization.isCurrent() && mayCapture(principalId, workspace),
    verifyWrite: () => runFeatureEffect(authorization.verify()),
  };
}

const drainWorkspaces = Effect.fn("BackgroundCapture.drainWorkspaces")(function* (
  principalId: string,
  workspaces: readonly WorkspaceSummary[],
  queue: CaptureQueue,
  network: CaptureNetwork,
  authorization: BackgroundAuthorization,
): Effect.fn.Return<BackgroundDrainOutcome, BackgroundError> {
  let drainedWorkspaces = 0;
  let completedCount = 0;

  for (const workspace of workspaces) {
    if (!mayCapture(principalId, workspace)) continue;
    if (!(yield* authorization.verify())) break;
    const access = captureAccess(principalId, workspace, authorization);
    const result = yield* fromMobilePromise(() =>
      queue.drain(access, network, { reconnect: true, signedIn: true }),
    );
    drainedWorkspaces += 1;
    completedCount += result.completed.length;
  }

  return {
    status: authorization.isCurrent() ? "ok" : "account_changed",
    drainedWorkspaces,
    completedCount,
  };
});

const drainWritableWorkspaces = Effect.fn("BackgroundCapture.drainWritableWorkspaces")(function* (
  principalId: string,
  api: ApiRunner,
  queue: BackgroundDrainDeps["queue"],
  network: CaptureNetwork,
  authorization: BackgroundAuthorization,
) {
  const result = yield* fromMobilePromise(() =>
    api.run((client) => client.myWorkspaces.listMine()),
  );
  if (result._tag !== "Ok")
    return noWork(result.error._tag === "Unauthorized" ? "signed_out" : "error");
  return yield* drainWorkspaces(
    principalId,
    result.value,
    queue ?? captureQueue,
    network,
    authorization,
  );
});

const credentialsFor = (token: string | null): ApiCredentials =>
  token === null ? { _tag: "SessionCookie" } : { _tag: "Bearer", token };

const createTransfer = Effect.fn("BackgroundCapture.createTransfer")(function* (
  deps: BackgroundDrainDeps,
  origin: string,
  token: string | null,
) {
  if (deps.createTransfer !== undefined) return deps.createTransfer(origin, token);
  const { makeTransfer } = yield* fromMobilePromise(
    () => import("../../platform/transfer/transfer"),
  );
  return makeTransfer({ origin, credentials: credentialsFor(token) });
});

const disposeApi = (api: ApiRunner & { readonly dispose: () => Promise<void> }) =>
  fromMobilePromise(() => api.dispose()).pipe(Effect.catch((error) => Effect.die(error.cause)));

const drainInBackground = Effect.fn("BackgroundCapture.drain")(function* (
  deps: BackgroundDrainDeps = {},
): Effect.fn.Return<BackgroundDrainOutcome, BackgroundError> {
  const origin = deps.origin ?? apiOrigin();
  const usesBearer = deps.usesBearer ?? tokenStore.usesBearer;
  const readToken = deps.readToken ?? readStoredToken;
  const isOnline = onlineCheck(deps.isOnline);
  const queue = deps.queue;
  if (!(yield* isOnline())) return noWork("offline");

  const session = yield* readBackgroundSession(
    origin,
    deps.authFetch ?? makeAuthFetch,
    usesBearer,
    readToken,
  );
  if (session.status !== "ok") return noWork(session.status);

  const { user, token, authorization } = session;
  if (deps.createApi === undefined) return noWork("error");
  const api = deps.createApi(origin, token, user.id);
  const transfer = yield* createTransfer(deps, origin, token);
  const network = makeNetwork(api, transfer, authorization, isOnline);
  return yield* fromMobilePromise(() => api.session((s) => s.activate(user.id))).pipe(
    Effect.andThen(drainWritableWorkspaces(user.id, api, queue, network, authorization)),
    Effect.ensuring(disposeApi(api)),
  );
});

export const runBackgroundCaptureDrain = (deps?: BackgroundDrainDeps) =>
  runFeatureEffect(drainInBackground(deps).pipe(Effect.catch((error) => Effect.die(error.cause))));
