import { Api } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import { UiError } from "../api/errors";
import type { IssuedEdit, OnlineCall, OnlineClient } from "./online";
import { type OnlineOperation, policyFor } from "./policy";
import type { ContractClient } from "./specs";

type MemberOf<T> = T extends object ? T[keyof T] : never;
type EndpointCall = ReturnType<MemberOf<MemberOf<ContractClient>>>;
type Response = Effect.Effect<unknown, Effect.Error<EndpointCall>>;
/** Single online interception seam covering saved views and write-through confirmations (ADR-0018). */
export type Intercept = (
  call: OnlineCall,
  decision: OnlineOperation,
  remote: Response,
) => Effect.Effect<unknown, Effect.Error<Response> | Cause.TimeoutError>;
type Guard = (call: OnlineCall) => Effect.Effect<void, UiError>;
type Send = (
  call: OnlineCall,
  decision: OnlineOperation,
  remote: Response,
) => Effect.Effect<unknown, Effect.Error<Response> | Cause.TimeoutError>;

// Project onto fresh objects so enumeration and property descriptors never reveal raw methods.
const project = <T extends object>(
  source: T,
  pick: (key: string, value: T[keyof T]) => unknown,
): T => {
  const copy = { ...source };
  for (const key of Reflect.ownKeys(copy)) {
    const value = Predicate.isString(key) ? pick(key, Reflect.get(source, key)) : undefined;
    if (value === undefined) Reflect.deleteProperty(copy, key);
    else Reflect.set(copy, key, value);
  }
  return copy;
};

const methods = new Map<string, string>();
for (const [group, definition] of Rec.toEntries(Api.groups)) {
  for (const [key, endpoint] of Rec.toEntries<string, { method: string; path: string }>(
    definition.endpoints,
  ))
    methods.set(`${group}.${key}`, endpoint.method);
}

export const onlineClient =
  (guard: Guard) =>
  (client: ContractClient, intercept?: Intercept): OnlineClient => {
    const send: Send = (call, decision, remote) =>
      intercept === undefined ? remote : intercept(call, decision, remote);
    return project(client, (group, members) => {
      if (!(methodsByGroup.has(group) && Predicate.isObject(members))) return;
      return project(members, (endpoint, member) => {
        const decision = policyFor({ group, endpoint });
        const method = methods.get(`${group}.${endpoint}`);
        if (
          decision === undefined ||
          !("authority" in decision) ||
          method === undefined ||
          !Predicate.isFunction(member)
        )
          return;
        if (decision.kind === "issued") return issuedEdit(client, guard, send, decision);
        if (decision.kind === "paymentRemoval")
          return removePayment(client, guard, send, decision, method);
        if (decision.kind === "bankMovementAllocate")
          return allocateBankMovement(client, guard, send, decision, method);
        if (decision.kind === "scheduled") return scheduledEdit(client, guard, send, decision);
        return (...args: ReadonlyArray<unknown>) => {
          const call: OnlineCall = { group, endpoint, method, request: args[0] };
          return Effect.andThen(guard(call), () =>
            send(call, decision, Reflect.apply(member, members, args)),
          );
        };
      });
    });
  };
const methodsByGroup = new Set<string>(Rec.keys(Api.groups));

// The patch shapes overlap. A caller's assertion alone cannot distinguish a draft.
// Check again after the read so a session change or new queued edit stops the PATCH.
const issuedEdit = (client: ContractClient, guard: Guard, send: Send, decision: OnlineOperation) =>
  Effect.fn("LocalRemote.issuedEdit")(function* (request: IssuedEdit) {
    if (request.status !== "issued") return yield* Effect.fail(UiError.unexpected());
    const { params, headers, payload } = request;
    const call: OnlineCall = { group: "documents", endpoint: "edit", method: "PATCH", request };
    yield* guard(call);
    const current = yield* client.documents.get({ params });
    if (current.status !== "issued") return yield* Effect.fail(UiError.unexpected());
    yield* guard(call);
    return yield* send(call, decision, client.documents.edit({ params, headers, payload }));
  });

// The parent belongs to the local guard. The HTTP endpoint takes only the payment id.
const removePayment = (
  client: ContractClient,
  guard: Guard,
  send: Send,
  decision: OnlineOperation,
  method: string,
) =>
  Effect.fn("LocalRemote.removePayment")(function* (
    request: Parameters<OnlineClient["payments"]["remove"]>[0],
  ) {
    const { parent, params, payload } = request;
    if (
      !(
        Predicate.isReadonlyObject(parent) &&
        (Predicate.isString(Reflect.get(parent, "expenseId")) ||
          Predicate.isString(Reflect.get(parent, "documentId")))
      )
    )
      return yield* Effect.fail(UiError.pendingSync);
    const call: OnlineCall = { group: "payments", endpoint: "remove", method, request };
    yield* guard(call);
    return yield* send(call, decision, client.payments.remove({ params, payload }));
  });

type AllocateBankMovementRequest = Parameters<OnlineClient["bankMovements"]["allocate"]>[0];
type AllocationItem = AllocateBankMovementRequest["payload"]["allocations"][number];

const hasAllocationTarget = (entry: AllocationItem): boolean => {
  if (!Predicate.isReadonlyObject(entry)) return false;
  const target = Reflect.get(entry, "target");
  return (
    Predicate.isReadonlyObject(target) &&
    (Predicate.isString(Reflect.get(target, "document")) ||
      Predicate.isString(Reflect.get(target, "expense")))
  );
};

// Every allocation leg targets a Document or Expense that may have undrained local edits.
const allocateBankMovement = (
  client: ContractClient,
  guard: Guard,
  send: Send,
  decision: OnlineOperation,
  method: string,
) =>
  Effect.fn("LocalRemote.allocateBankMovement")(function* (request: AllocateBankMovementRequest) {
    const allocations = request.payload.allocations;
    if (
      !Arr.isArray(allocations) ||
      allocations.length === 0 ||
      !Arr.every(allocations, hasAllocationTarget)
    )
      return yield* Effect.fail(UiError.pendingSync);
    const call: OnlineCall = { group: "bankMovements", endpoint: "allocate", method, request };
    yield* guard(call);
    return yield* send(call, decision, client.bankMovements.allocate(request));
  });

declare const update: ContractClient["templates"]["update"];
type ScheduledEdit = Parameters<typeof update<"decoded-only">>[0];

// A paused schedule is still attached. If it changes after the read, If-Match fences the PUT.
const scheduledEdit = (
  client: ContractClient,
  guard: Guard,
  send: Send,
  decision: OnlineOperation,
) =>
  Effect.fn("LocalRemote.scheduledEdit")(function* (request: ScheduledEdit) {
    const { params, headers, payload } = request;
    const call: OnlineCall = { group: "templates", endpoint: "update", method: "PUT", request };
    yield* guard(call);
    const current = yield* client.templates.get({ params });
    if (current.schedule === null) return yield* Effect.fail(UiError.unexpected());
    yield* guard(call);
    return yield* send(call, decision, client.templates.update({ params, headers, payload }));
  });
