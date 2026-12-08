import type { Message } from "../transport";

export type { Message } from "../transport";

export const view = (message: Message): string => message.body;
