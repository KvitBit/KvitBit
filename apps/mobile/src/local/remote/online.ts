/**
 * The online-only facade (ADR-0014 guarding layer 1): the typed client without the endpoints the
 * store owns, with the store's guard run before every remaining call. Proxies keep the client's
 * type, so no assertion is needed to hand it out as an `OnlineClient`.
 */

import { Api } from "@kvitbit/api-contract";
import type { UiError } from "@kvitbit/ui-port/api";
import type { KvitbitApiClient } from "@kvitbit/ui-port/api/transport";
import { isStoreEndpoint, type OnlineCall, type OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

type Guard = (call: OnlineCall) => Effect.Effect<void, UiError>;

type MemberOf<T> = T extends object ? T[keyof T] : never;
type EndpointCall = ReturnType<MemberOf<MemberOf<KvitbitApiClient>>>;

/**
 * The endpoint's HTTP method from the contract definitions. An endpoint missing there counts as a
 * write (`POST`), so the guard checks it rather than letting it through as a read.
 */
const methodOf = (group: string, endpoint: string): string => {
  const definition: unknown = Reflect.get(Api.groups, group);
  const endpoints: unknown = Predicate.hasProperty(definition, "endpoints")
    ? definition.endpoints
    : undefined;
  const found: unknown = Predicate.isObject(endpoints)
    ? Reflect.get(endpoints, endpoint)
    : undefined;
  return Predicate.hasProperty(found, "method") && Predicate.isString(found.method)
    ? found.method
    : "POST";
};

/** Wraps one endpoint so `guard` runs before the call it builds. */
const guarded = <M>(group: string, endpoint: string, member: M, guard: Guard): M => {
  if (!Predicate.isFunction(member)) return member;
  const method = methodOf(group, endpoint);
  return new Proxy(member, {
    apply(target, receiver, args) {
      // The proxy forwards a call made through the generated client's endpoint signature.
      const call: Effect.Effect<unknown, Effect.Error<EndpointCall>> = Reflect.apply(
        target,
        receiver,
        args,
      );
      const request: unknown = args[0];
      return Effect.andThen(guard({ group, endpoint, method, request }), call);
    },
  });
};

const isDropped = (group: string, key: string | symbol): boolean =>
  Predicate.isString(key) && isStoreEndpoint(group, key);

const guardGroup = <G extends object>(group: string, members: G, guard: Guard): G =>
  new Proxy(members, {
    get(target, key, receiver) {
      if (isDropped(group, key)) return;
      const member: unknown = Reflect.get(target, key, receiver);
      return Predicate.isString(key) ? guarded(group, key, member, guard) : member;
    },
    has: (target, key) => !isDropped(group, key) && Reflect.has(target, key),
    ownKeys: (target) => Arr.filter(Reflect.ownKeys(target), (key) => !isDropped(group, key)),
    getOwnPropertyDescriptor: (target, key) =>
      isDropped(group, key) ? undefined : Reflect.getOwnPropertyDescriptor(target, key),
  });

/** `client` minus `STORE_ENDPOINTS`, each remaining call preceded by `guard`. */
export const onlineClient =
  (guard: Guard) =>
  (client: KvitbitApiClient): OnlineClient =>
    new Proxy(client, {
      get(target, key, receiver) {
        const member: unknown = Reflect.get(target, key, receiver);
        if (!Predicate.isString(key)) return member;
        return Predicate.isObject(member) && !Predicate.isFunction(member)
          ? guardGroup(key, member, guard)
          : guarded(key, key, member, guard);
      },
    });
