// biome-ignore lint/style/useImportType: verbatimModuleSyntax keeps this import at runtime.
import { type Message } from "../transport";

export const view = (message: Message): string => message.body;
