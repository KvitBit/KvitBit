/**
 * Re-exports of the shared `@kvitbit/domain/ports` `RemoteAddressBook` shapes and errors so
 * adapters, core and server wiring share a single nominal error and port contract.
 */
export {
  type BookConnection,
  type CarddavError,
  CarddavRefused,
  CarddavUnavailable,
  type CardFetchResult,
  type RemoteCardData,
} from "@kvitbit/domain/ports";
