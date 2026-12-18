import { fileURLToPath } from "node:url";

/** Absolute path to the committed Drizzle SQL migrations (`packages/db/drizzle`). */
export const migrationsFolder: string = fileURLToPath(new URL("../drizzle", import.meta.url));
