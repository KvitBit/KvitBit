// Metro resolves sqlite-lock.native on device. Bun has no Expo module registry.
import { makeSqliteLocks } from "./sqlite-lock-factory";
export const sqliteLocks = makeSqliteLocks(null);
