export { isPublicAddress } from "./address";
export { syntheticUid } from "./cards";
export {
  CarddavClient,
  type CarddavClientOptions,
  type CarddavClientService,
  type CardRef,
  layer,
  makeCarddavClient,
} from "./client";
export { defaultPolicy, type EgressPolicy, makeEgress } from "./egress";
export type {
  BookConnection,
  BookKind,
  CarddavError,
  CardFetchResult,
  RemoteCardData,
} from "./types";
export {
  CarddavRefused,
  CarddavUnavailable,
  UnavailableReason,
} from "./types";
