import { registerNativeDatabase } from "./native-database-slot";
import { openNativeDatabase } from "./sqlite.native";

registerNativeDatabase(() => openNativeDatabase());
