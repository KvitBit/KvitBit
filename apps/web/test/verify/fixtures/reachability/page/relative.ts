import { send } from "../transport/index.js";

export const view = (): string => send("relative").body;
