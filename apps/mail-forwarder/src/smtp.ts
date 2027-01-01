import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
/**
 * Effect-managed receive-only RFC 5321 + RFC 3207 (STARTTLS) SMTP server.
 *
 * Security invariants:
 * - Zero open relay: only explicitly allowlisted `<alias>@<domain>` recipients are accepted.
 * - Strictly bounded memory: command lines, total message bytes, concurrent connections,
 *   per-IP concurrency, and per-IP message rate are all hard-capped.
 * - Opportunistic STARTTLS upgrades sockets in-place via `tls.TLSSocket` and clears prior
 *   SMTP transaction state per RFC 3207 section 4.2.
 * - Strict CRLF-terminated `.\r\n` end-of-DATA (blocks SMTP smuggling) + RFC 5321 dot-unstuffing.
 * - Scoped lifecycle via `Effect.acquireRelease`; message handling runs inside the caller's
 *   Effect context via `Effect.runForkWith`.
 */

import net from "node:net";
import tls from "node:tls";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Str from "effect/String";
import { isValidMailbox, trimAsciiWsp } from "./mime";
import type { InboundMessage, RelayResult } from "./relay";

const angleMatchPattern = /^<[ \t]*([^<>]*?)[ \t]*>(.*)$/;
const spaceIdxPattern = /[ \t]/;
const sizePattern = /(?:^|[ \t])SIZE=(\d+)(?:[ \t]|$)/i;
const fromPattern = /^FROM:/i;
const handleCommandLinePattern = /^TO:/i;
const trailingDotPattern = /\.$/;
const bankMailRecipientPattern = /^bank\.([a-z0-9]{32})@(.+)$/;

const parseBankMailTokenImpl = (recipient: string, bankMailDomain: string): string | null => {
  const normalizedDomain = Str.replace(
    trailingDotPattern,
    "",
  )(Str.toLowerCase(trimAsciiWsp(bankMailDomain)));
  if (normalizedDomain.length === 0) return null;
  const normalizedRecipient = Str.toLowerCase(trimAsciiWsp(recipient));
  const match = Option.getOrNull(Str.match(bankMailRecipientPattern)(normalizedRecipient));
  if (match === null) return null;
  const token = match[1];
  const domain = match[2];
  return token !== undefined && domain === normalizedDomain ? token : null;
};

/**
 * Extracts the 32-character lowercase alphanumeric routing token from a strict
 * `bank.<token>@<bankMailDomain>` recipient address, or returns `null` if invalid.
 */
export const parseBankMailToken: {
  (bankMailDomain: string): (recipient: string) => string | null;
  (recipient: string, bankMailDomain: string): string | null;
} = Fn.dual(2, parseBankMailTokenImpl);

export class SmtpBindError extends Schema.TaggedError<
  SmtpBindError,
  { readonly brand: unique symbol }
>()("SmtpBindError", {
  host: Schema.String,
  port: Schema.Finite,
  reason: Schema.String,
}) {}

export interface SmtpServerOptions {
  readonly host: string;
  readonly port: number;
  readonly domain: string;
  readonly mxHost: string;
  readonly allowedRecipients: ReadonlySet<string>;
  readonly bankMailDomain?: string;
  readonly onMessage: (message: InboundMessage) => Effect.Effect<RelayResult>;
  readonly tlsCert?: Buffer | string;
  readonly tlsKey?: Buffer | string;
  readonly maxMessageBytes?: number;
  readonly maxConnections?: number;
  readonly maxConnectionsPerIp?: number;
  readonly maxMessagesPerIpWindow?: number;
  readonly rateWindowMs?: number;
  readonly commandTimeoutMs?: number;
  readonly sessionTimeoutMs?: number;
  readonly maxRecipients?: number;
  readonly maxBadCommands?: number;
  readonly now?: () => number;
}

export interface RunningSmtpServer {
  readonly server: net.Server;
  readonly port: number;
}

const DEFAULT_MAX_MESSAGE_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_CONNECTIONS = 20;
const DEFAULT_MAX_CONNECTIONS_PER_IP = 5;
const DEFAULT_MAX_MESSAGES_PER_IP_WINDOW = 30;
const DEFAULT_RATE_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const DEFAULT_SESSION_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_RECIPIENTS = 20;
const DEFAULT_MAX_BAD_COMMANDS = 10;
const MAX_COMMAND_LINE_BYTES = 8192;

const normalizeIp = (raw: string | undefined): string => {
  if (!(raw !== undefined && raw !== "")) return "unknown";
  return Str.startsWith("::ffff:")(raw) ? Str.slice(7)(raw) : raw;
};

const splitEnvelopePath = (args: string): { address: string; rest: string } => {
  const trimmed = trimAsciiWsp(args);
  const angleMatch = Option.getOrNull(Str.match(angleMatchPattern)(trimmed));
  if (angleMatch !== null) {
    return {
      address: trimAsciiWsp(angleMatch[1] ?? ""),
      rest: trimAsciiWsp(angleMatch[2] ?? ""),
    };
  }
  const spaceIdx = Option.getOrElse(Str.search(spaceIdxPattern)(trimmed), () => -1);
  if (spaceIdx === -1) return { address: trimmed, rest: "" };
  return {
    address: Str.slice(0, spaceIdx)(trimmed),
    rest: trimAsciiWsp(Str.slice(spaceIdx)(trimmed)),
  };
};

const normalizeEnvelopeAddress = (
  address: string,
  allowEmpty: boolean,
  barePostmasterDomain?: string,
): string | undefined => {
  if (address.length === 0) return allowEmpty ? "" : undefined;
  if (
    !allowEmpty &&
    barePostmasterDomain !== undefined &&
    Str.toLowerCase(address) === "postmaster"
  ) {
    return `postmaster@${Str.toLowerCase(barePostmasterDomain)}`;
  }
  return isValidMailbox(address) ? Str.toLowerCase(address) : undefined;
};

const parseSizeParam = (rest: string): number | undefined => {
  const digits = Option.getOrNull(Str.match(sizePattern)(rest))?.[1];
  if (digits === undefined) return undefined;
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/**
 * Parses `MAIL FROM:<addr> [params...]` or `RCPT TO:<addr> [params...]`.
 * Supports RFC 6531 (`SMTPUTF8`) internationalized addresses and RFC 5321 §4.5.1
 * bare `<Postmaster>` recipient syntax when `barePostmasterDomain` is provided.
 */
const parseEnvelopePathImpl = (
  args: string,
  allowEmpty: boolean,
  barePostmasterDomain?: string,
): { address: string; sizeParam?: number } | undefined => {
  const { address, rest } = splitEnvelopePath(args);
  const normalized = normalizeEnvelopeAddress(address, allowEmpty, barePostmasterDomain);
  if (normalized === undefined) return undefined;
  const sizeParam = parseSizeParam(rest);
  return sizeParam === undefined ? { address: normalized } : { address: normalized, sizeParam };
};

type EnvelopePath = ReturnType<typeof parseEnvelopePathImpl>;

export const parseEnvelopePath: {
  (allowEmpty: boolean, barePostmasterDomain?: string): (args: string) => EnvelopePath;
  (args: string, allowEmpty: boolean, barePostmasterDomain?: string): EnvelopePath;
} = Fn.dual((args) => Predicate.isString(args[0]), parseEnvelopePathImpl);

const smtpLimits = (options: SmtpServerOptions) => ({
  maxMessageBytes: options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES,
  maxConnections: options.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
  maxConnectionsPerIp: options.maxConnectionsPerIp ?? DEFAULT_MAX_CONNECTIONS_PER_IP,
  maxMessagesPerIpWindow: options.maxMessagesPerIpWindow ?? DEFAULT_MAX_MESSAGES_PER_IP_WINDOW,
  rateWindowMs: options.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS,
  commandTimeoutMs: options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
  sessionTimeoutMs: options.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS,
  maxRecipients: options.maxRecipients ?? DEFAULT_MAX_RECIPIENTS,
  maxBadCommands: options.maxBadCommands ?? DEFAULT_MAX_BAD_COMMANDS,
});

type SmtpLimits = ReturnType<typeof smtpLimits>;

class ConnectionLimits {
  private readonly limits: SmtpLimits;
  private activeConnections = 0;
  private readonly ipConnections = new Map<string, number>();

  constructor(limits: SmtpLimits) {
    this.limits = limits;
  }

  admit(ip: string): boolean {
    const currentForIp = this.ipConnections.get(ip) ?? 0;
    if (this.activeConnections >= this.limits.maxConnections) return false;
    if (currentForIp >= this.limits.maxConnectionsPerIp) return false;

    this.activeConnections += 1;
    this.ipConnections.set(ip, currentForIp + 1);
    return true;
  }

  release(ip: string): void {
    this.activeConnections = Math.max(0, this.activeConnections - 1);
    const count = (this.ipConnections.get(ip) ?? 1) - 1;
    if (count <= 0) this.ipConnections.delete(ip);
    else this.ipConnections.set(ip, count);
  }
}

const pruneMessageTimestamps = (timestamps: Map<string, Array<number>>, cutoff: number): void => {
  for (const [ip, list] of timestamps) {
    const recent = Arr.filter(list, (ts) => ts >= cutoff);
    if (recent.length === 0) timestamps.delete(ip);
    else timestamps.set(ip, recent);
  }
};

const makeMessageRateLimiter = (limits: SmtpLimits, nowFn: () => number) => {
  const timestamps = new Map<string, Array<number>>();
  return (ip: string): boolean => {
    const now = nowFn();
    const cutoff = now - limits.rateWindowMs;
    const recent = Arr.filter(timestamps.get(ip) ?? [], (ts) => ts >= cutoff);
    if (recent.length >= limits.maxMessagesPerIpWindow) {
      timestamps.set(ip, recent);
      return false;
    }
    recent.push(now);
    timestamps.set(ip, recent);
    if (timestamps.size > 1000) pruneMessageTimestamps(timestamps, cutoff);
    return true;
  };
};

interface SmtpSessionContext {
  readonly options: Pick<
    SmtpServerOptions,
    "domain" | "mxHost" | "onMessage" | "tlsCert" | "tlsKey"
  >;
  readonly limits: Pick<
    SmtpLimits,
    "maxMessageBytes" | "commandTimeoutMs" | "sessionTimeoutMs" | "maxRecipients" | "maxBadCommands"
  >;
  readonly tlsEnabled: boolean;
  readonly normalizedAllowed: ReadonlySet<string>;
  readonly bankMailDomain: string | undefined;
  readonly releaseConnection: (ip: string) => void;
  readonly recordAndCheckRateLimit: (ip: string) => boolean;
  readonly run: (effect: Effect.Effect<void>) => void;
}

type CommandStatus = "continue" | "stop";

const splitCommand = (line: string) => {
  const spaceIdx = Option.getOrElse(Str.search(spaceIdxPattern)(line), () => -1);
  if (spaceIdx === -1) return { verb: Str.toUpperCase(line), args: "" };
  return {
    verb: Str.toUpperCase(Str.slice(0, spaceIdx)(line)),
    args: trimAsciiWsp(Str.slice(spaceIdx)(line)),
  };
};

class SmtpSession {
  private readonly remoteIp: string;
  private readonly context: SmtpSessionContext;
  private socket: net.Socket | tls.TLSSocket;
  private isTls = false;
  private closed: boolean;
  private heloDomain = "";
  private mailFrom: string | undefined;
  private rcptTo: Array<string> = [];
  private badCommands = 0;

  private mode: "command" | "data" = "command";
  private buffer: Buffer = Buffer.alloc(0);
  private dataChunks: Array<Buffer> = [];
  private dataBytes = 0;
  private dataOversized: boolean;
  private prevDataLineHadCrlf: boolean;
  private processing: boolean;

  private readonly sessionTimer: ReturnType<typeof setTimeout>;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly processBuffer: Effect.Effect<void>;

  constructor(socket: net.Socket, remoteIp: string, context: SmtpSessionContext) {
    this.socket = socket;
    this.remoteIp = remoteIp;
    this.context = context;
    this.closed = false;
    this.dataOversized = false;
    this.prevDataLineHadCrlf = true;
    this.processing = false;
    // @effect-diagnostics-next-line globalTimers:off -- Node net.Socket session timeout runs outside an Effect fiber.
    this.sessionTimer = setTimeout(
      () => this.expire("421 4.4.2 Session time limit exceeded"),
      context.limits.sessionTimeoutMs,
    );
    this.processBuffer = this.readBufferedLines().pipe(
      Effect.ensuring(Effect.sync(() => this.resumeReading())),
    );
  }

  start(): void {
    this.attachSocketListeners(this.socket);
    this.resetIdleTimer();
    this.writeLine(`220 ${this.context.options.mxHost} ESMTP Kvitbit`);
  }

  private expire(reply: string): void {
    if (this.closed) return;
    this.writeLine(reply);
    this.closeSocket();
  }

  private resetIdleTimer(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    // @effect-diagnostics-next-line globalTimers:off -- Node net.Socket idle timeout runs outside an Effect fiber.
    this.idleTimer = setTimeout(
      () => this.expire("421 4.4.2 Idle timeout"),
      this.context.limits.commandTimeoutMs,
    );
  }

  private cleanup(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.sessionTimer);
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.context.releaseConnection(this.remoteIp);
  }

  private writeLine(line: string): void {
    if (!(this.closed || this.socket.destroyed)) this.socket.write(`${line}\r\n`);
  }

  private closeSocket(): void {
    if (!this.socket.destroyed) this.socket.end();
    this.cleanup();
  }

  private resetTransaction(): void {
    this.mailFrom = undefined;
    this.rcptTo = [];
    this.clearData();
  }

  private clearData(): void {
    this.dataChunks = [];
    this.dataBytes = 0;
    this.dataOversized = false;
  }

  private handleBadCommand(code: string): "continue" {
    this.badCommands += 1;
    this.writeLine(code);
    if (this.badCommands >= this.context.limits.maxBadCommands) {
      this.writeLine("421 4.7.0 Too many bad commands");
      this.closeSocket();
    }
    return "continue";
  }

  private upgradeToTls(): void {
    const currentRaw = this.socket;
    currentRaw.removeAllListeners("data");
    currentRaw.removeAllListeners("error");
    currentRaw.removeAllListeners("close");
    this.buffer = Buffer.alloc(0);
    this.heloDomain = "";
    this.resetTransaction();

    currentRaw.resume();
    const tlsSocket = new tls.TLSSocket(currentRaw, {
      isServer: true,
      key: this.context.options.tlsKey,
      cert: this.context.options.tlsCert,
    });
    this.socket = tlsSocket;
    this.isTls = true;
    this.attachSocketListeners(tlsSocket);
    this.resetIdleTimer();
  }

  private greet(verb: "EHLO" | "HELO", args: string): "continue" {
    if (args === "") return this.handleBadCommand(`501 5.5.4 Syntax: ${verb} hostname`);
    this.heloDomain = Str.slice(0, 255)(args);
    this.resetTransaction();
    if (verb === "EHLO") this.writeExtensions();
    else this.writeLine(`250 ${this.context.options.mxHost}`);
    return "continue";
  }

  private writeExtensions(): void {
    const extensions = [
      this.context.options.mxHost,
      `SIZE ${this.context.limits.maxMessageBytes}`,
      "8BITMIME",
      "SMTPUTF8",
    ];
    if (this.context.tlsEnabled && !this.isTls) extensions.push("STARTTLS");
    for (let i = 0; i < extensions.length; i += 1) {
      const sep = i === extensions.length - 1 ? " " : "-";
      this.writeLine(`250${sep}${extensions[i]}`);
    }
  }

  private startTls(args: string): CommandStatus {
    if (!this.context.tlsEnabled || this.isTls) {
      return this.handleBadCommand("503 5.5.1 STARTTLS not available");
    }
    if (args.length > 0) return this.handleBadCommand("501 5.5.4 Syntax: STARTTLS");
    if (this.buffer.length > 0) {
      this.writeLine("501 5.5.4 Cannot pipeline commands after STARTTLS");
      this.closeSocket();
      return "stop";
    }
    this.writeLine("220 2.0.0 Ready to start TLS");
    this.upgradeToTls();
    return "stop";
  }

  private acceptSender(args: string): "continue" {
    if (this.heloDomain === "") return this.handleBadCommand("503 5.5.1 Send EHLO/HELO first");
    if (!fromPattern.test(args)) {
      return this.handleBadCommand("501 5.5.4 Syntax: MAIL FROM:<address>");
    }
    const parsed = parseEnvelopePath(Str.slice(5)(args), true);
    if (parsed === undefined) return this.handleBadCommand("501 5.1.7 Bad sender address syntax");
    if (parsed.sizeParam !== undefined && parsed.sizeParam > this.context.limits.maxMessageBytes) {
      this.writeLine("552 5.3.4 Message size exceeds fixed maximum message size");
      return "continue";
    }
    this.resetTransaction();
    this.mailFrom = parsed.address;
    this.writeLine("250 2.1.0 OK");
    return "continue";
  }

  private acceptRecipient(args: string): "continue" {
    if (this.mailFrom === undefined) return this.handleBadCommand("503 5.5.1 Need MAIL command");
    if (!handleCommandLinePattern.test(args)) {
      return this.handleBadCommand("501 5.5.4 Syntax: RCPT TO:<address>");
    }
    if (this.rcptTo.length >= this.context.limits.maxRecipients) {
      this.writeLine("452 4.5.3 Too many recipients");
      return "continue";
    }
    return this.addRecipient(
      parseEnvelopePath(Str.slice(3)(args), false, this.context.options.domain),
    );
  }

  private isBankRecipient(address: string): boolean {
    return (
      this.context.bankMailDomain !== undefined &&
      parseBankMailToken(address, this.context.bankMailDomain) !== null
    );
  }

  private addRecipient(parsed: EnvelopePath): "continue" {
    if (parsed === undefined || parsed.address === "") {
      return this.handleBadCommand("501 5.1.3 Bad recipient address syntax");
    }
    const isAllowedBank = this.isBankRecipient(parsed.address);
    if (!(this.context.normalizedAllowed.has(parsed.address) || isAllowedBank)) {
      this.writeLine("550 5.1.1 User unknown");
      return "continue";
    }
    const firstRecipient = this.rcptTo[0];
    if (firstRecipient !== undefined && this.isBankRecipient(firstRecipient) !== isAllowedBank) {
      this.writeLine("452 4.5.3 Split delivery required for bank-feed recipients");
      return "continue";
    }
    if (!this.rcptTo.includes(parsed.address)) this.rcptTo.push(parsed.address);
    this.writeLine("250 2.1.5 OK");
    return "continue";
  }

  private beginData(): CommandStatus {
    if (this.mailFrom === undefined || this.rcptTo.length === 0) {
      return this.handleBadCommand("503 5.5.1 Need MAIL and RCPT commands");
    }
    if (!this.context.recordAndCheckRateLimit(this.remoteIp)) {
      this.writeLine("421 4.7.1 Rate limit exceeded, try again later");
      this.closeSocket();
      return "stop";
    }
    this.mode = "data";
    this.clearData();
    this.prevDataLineHadCrlf = true;
    this.writeLine("354 End data with <CR><LF>.<CR><LF>");
    return "continue";
  }

  private commandLineTooLong(): "stop" {
    this.writeLine("500 5.5.2 Line too long");
    this.closeSocket();
    return "stop";
  }

  private handleCommandLine(line: Buffer): CommandStatus {
    if (line.length > MAX_COMMAND_LINE_BYTES) return this.commandLineTooLong();
    const { verb, args } = splitCommand(line.toString("utf8"));
    return this.dispatchCommand(verb, args);
  }

  private dispatchCommand(verb: string, args: string): CommandStatus {
    switch (verb) {
      case "EHLO":
      case "HELO":
        return this.greet(verb, args);
      case "STARTTLS":
        return this.startTls(args);
      case "MAIL":
        return this.acceptSender(args);
      case "RCPT":
        return this.acceptRecipient(args);
      case "DATA":
        return this.beginData();
      case "RSET":
        this.resetTransaction();
        this.writeLine("250 2.0.0 OK");
        return "continue";
      case "NOOP":
        this.writeLine("250 2.0.0 OK");
        return "continue";
      case "VRFY":
        this.writeLine("252 2.5.2 Cannot VRFY user");
        return "continue";
      case "QUIT":
        this.writeLine(`221 2.0.0 ${this.context.options.mxHost} closing connection`);
        this.closeSocket();
        return "stop";
      default:
        return this.handleBadCommand("500 5.5.1 Command unrecognized");
    }
  }

  private markDataOversized(): void {
    this.dataOversized = true;
    this.dataChunks = [];
  }

  private appendDataLine(rawLine: Buffer): void {
    if (this.dataOversized) return;
    const unstuffed =
      rawLine.length >= 2 && rawLine[0] === 46 && rawLine[1] === 46 ? rawLine.subarray(1) : rawLine;
    const needed = unstuffed.byteLength + 2;
    if (this.dataBytes + needed > this.context.limits.maxMessageBytes) {
      this.markDataOversized();
      return;
    }
    this.dataChunks.push(Buffer.from(unstuffed), Buffer.from("\r\n"));
    this.dataBytes += needed;
  }

  private handleIncompleteLine(): void {
    if (this.mode === "command") {
      if (this.buffer.length > MAX_COMMAND_LINE_BYTES) this.commandLineTooLong();
      return;
    }
    if (this.buffer.length > this.context.limits.maxMessageBytes) {
      this.markDataOversized();
      this.buffer = Buffer.alloc(0);
    }
  }

  private takeBufferedLine(lfIdx: number) {
    const hasCrlf = lfIdx > 0 && this.buffer[lfIdx - 1] === 13;
    const line = this.buffer.subarray(0, hasCrlf ? lfIdx - 1 : lfIdx);
    this.buffer = this.buffer.subarray(lfIdx + 1);
    this.resetIdleTimer();
    return { line, hasCrlf };
  }

  private isDataTerminator(line: Buffer, hasCrlf: boolean): boolean {
    return this.prevDataLineHadCrlf && hasCrlf && line.length === 1 && line[0] === 46;
  }

  private *finishData() {
    this.mode = "command";
    this.prevDataLineHadCrlf = true;

    if (this.dataOversized) {
      this.resetTransaction();
      this.writeLine("552 5.3.4 Message size exceeds fixed maximum message size");
      return;
    }

    const message: InboundMessage = {
      remoteIp: this.remoteIp,
      tls: this.isTls,
      helo: this.heloDomain,
      mailFrom: this.mailFrom ?? "",
      rcptTo: [...this.rcptTo],
      rawBytes: Buffer.concat(this.dataChunks),
    };
    this.resetTransaction();
    const result = yield* Effect.suspend(() => this.context.options.onMessage(message)).pipe(
      Effect.catchDefect((defect) => {
        const rawName = Predicate.isError(defect) ? defect.name : "UnknownDefect";
        const defectClass = Str.replace(/[^A-Za-z0-9_]/g, "")(rawName) || "UnknownDefect";
        return Effect.logError("smtp_message_handler_defect").pipe(
          Effect.annotateLogs({ remoteIp: message.remoteIp, defectClass }),
          Effect.as({
            smtpCode: 451 as const,
            smtpMessage: "4.3.0 Temporary local error",
          }),
        );
      }),
    );
    this.writeLine(`${result.smtpCode} ${result.smtpMessage}`);
  }

  private readBufferedLines(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      while (!this.closed) {
        const lfIdx = this.buffer.indexOf(10);
        if (lfIdx === -1) {
          this.handleIncompleteLine();
          return;
        }
        const { line, hasCrlf } = this.takeBufferedLine(lfIdx);
        if (this.mode === "command") {
          if (this.handleCommandLine(line) === "stop") return;
        } else if (this.isDataTerminator(line, hasCrlf)) {
          yield* this.finishData();
        } else {
          this.prevDataLineHadCrlf = hasCrlf;
          this.appendDataLine(line);
        }
      }
    });
  }

  private resumeReading(): void {
    this.processing = false;
    if (!(this.closed || this.socket.destroyed)) this.socket.resume();
  }

  private onSocketData(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    if (this.processing) return;
    this.processing = true;
    this.socket.pause();
    this.context.run(this.processBuffer);
  }

  private attachSocketListeners(target: net.Socket | tls.TLSSocket): void {
    target.on("data", (chunk: Buffer) => this.onSocketData(chunk));
    target.on("error", () => this.cleanup());
    target.on("close", () => this.cleanup());
  }
}

const createRawSmtpServer = (
  options: SmtpServerOptions,
  run: (effect: Effect.Effect<void>) => void,
  defaultNow: () => number,
): net.Server => {
  const limits = smtpLimits(options);
  const nowFn = options.now ?? defaultNow;
  const tlsEnabled = Boolean(options.tlsCert && options.tlsKey);
  const normalizedAllowed = new Set<string>();
  for (const recipient of options.allowedRecipients) {
    normalizedAllowed.add(Str.toLowerCase(Str.trim(recipient)));
  }
  const normalizedBankDomain = normalizeOptionalBankDomain(options.bankMailDomain);
  const connectionLimits = new ConnectionLimits(limits);
  const context: SmtpSessionContext = {
    options,
    limits,
    tlsEnabled,
    normalizedAllowed,
    bankMailDomain: normalizedBankDomain,
    releaseConnection: (ip) => connectionLimits.release(ip),
    recordAndCheckRateLimit: makeMessageRateLimiter(limits, nowFn),
    run,
  };

  return net.createServer((rawSocket) => {
    const remoteIp = normalizeIp(rawSocket.remoteAddress);
    if (!connectionLimits.admit(remoteIp)) {
      rawSocket.write("421 4.7.0 Too many connections, try again later\r\n");
      rawSocket.end();
      return;
    }
    new SmtpSession(rawSocket, remoteIp, context).start();
  });
};

function normalizeOptionalBankDomain(domain: string | undefined): string | undefined {
  if (domain === undefined) return undefined;
  const normalized = Str.replace(trailingDotPattern, "")(Str.toLowerCase(trimAsciiWsp(domain)));
  return normalized.length > 0 ? normalized : undefined;
}

export const startSmtpServer = (
  options: SmtpServerOptions,
): Effect.Effect<RunningSmtpServer, SmtpBindError, Scope.Scope> =>
  Effect.gen(function* () {
    const inbox = yield* Queue.unbounded<Effect.Effect<void>>();
    yield* Queue.take(inbox).pipe(
      Effect.flatMap((effect) => Effect.forkScoped(effect)),
      Effect.forever,
      Effect.forkScoped,
    );
    const clock = yield* Clock.Clock;
    const server = createRawSmtpServer(
      options,
      (effect) => {
        Queue.offerUnsafe(inbox, effect);
      },
      () => clock.currentTimeMillisUnsafe(),
    );

    return yield* Effect.acquireRelease(
      Effect.callback<RunningSmtpServer, SmtpBindError>((resume) => {
        const onError = (error: Error) => {
          server.off("listening", onListening);
          resume(
            Effect.fail(
              SmtpBindError.make({
                host: options.host,
                port: options.port,
                reason: error.message,
              }),
            ),
          );
        };
        const onListening = () => {
          server.off("error", onError);
          const addr = server.address();
          const boundPort = addr === null || Predicate.isString(addr) ? options.port : addr.port;
          resume(Effect.succeed({ server, port: boundPort }));
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(options.port, options.host);
      }),
      ({ server: running }) =>
        Effect.callback<void>((resume) => {
          running.close(() => resume(Effect.void));
        }),
    );
  });
