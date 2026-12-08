import { send } from "../transport";

export const load = (): string => send("load").body;
