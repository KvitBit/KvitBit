import { requireOptionalNativeModule } from "expo";
import { makeSqliteLocks, type ReplayLockModule, type SqliteLocks } from "./sqlite-lock-factory";

export const sqliteLocks: SqliteLocks = makeSqliteLocks(
  requireOptionalNativeModule<ReplayLockModule>("KvitbitLock"),
);
