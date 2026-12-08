/** Stand-in for the transport subpath: the sink the walker must not reach from `page/`. */
export interface Message {
  readonly body: string;
}

export const send = (body: string): Message => ({ body });
