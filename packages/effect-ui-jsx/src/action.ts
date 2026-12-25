import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";

export const ActionEnvelope: unique symbol = Symbol.for("@kvitbit/effect-ui-jsx/ActionEnvelope");
declare const SendTypeId: unique symbol;

export interface Action {
  readonly [ActionEnvelope]: true;
  readonly owner: symbol;
  readonly message: unknown;
}

export interface Send<in Message> {
  (message: Message): Action;
  readonly [SendTypeId]: true;
}

const isActionEnvelope = <Message>(value: Message | Action): value is Action =>
  Predicate.isObject(value) &&
  Predicate.hasProperty(value, ActionEnvelope) &&
  value[ActionEnvelope] === true &&
  Predicate.hasProperty(value, "owner") &&
  Predicate.isSymbol(value.owner) &&
  Predicate.hasProperty(value, "message");

export function createSend<Message>(owner: symbol): Send<Message>;
export function createSend<Message>(owner: symbol): (message: Message) => Action {
  return function send(message) {
    return Object.freeze({
      [ActionEnvelope]: true as const,
      owner,
      message,
    });
  };
}

const assertActionOwnerImpl = <Message>(owner: symbol, value: Message | Action): void => {
  if (isActionEnvelope(value) && value.owner !== owner) {
    // biome-ignore lint/plugin: Reject foreign messages synchronously at the update boundary.
    throw new Error("Action belongs to a different component");
  }
};

export const assertActionOwner: {
  <Message>(value: Message | Action): (owner: symbol) => void;
  <Message>(owner: symbol, value: Message | Action): void;
} = Fn.dual(2, assertActionOwnerImpl);

function unwrapActionImpl<Message>(value: Message | Action): Message;
function unwrapActionImpl<Message>(value: Message | Action) {
  return isActionEnvelope(value) ? value.message : value;
}

export const unwrapAction: {
  (action: Action): unknown;
  <Message>(value: Message): Message;
} = unwrapActionImpl;

function unwrapActionForImpl<Message>(owner: symbol, value: Message | Action): Message;
function unwrapActionForImpl<Message>(owner: symbol, value: Message | Action) {
  assertActionOwnerImpl(owner, value);
  return isActionEnvelope(value) ? value.message : value;
}

export const unwrapActionFor: {
  (action: Action): (owner: symbol) => unknown;
  <Message>(value: Message): (owner: symbol) => Message;
  (owner: symbol, action: Action): unknown;
  <Message>(owner: symbol, value: Message): Message;
} = Fn.dual(2, unwrapActionForImpl);
