import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";

declare const ActionTypeId: unique symbol;
declare const SendTypeId: unique symbol;

export interface Action {
  readonly [ActionTypeId]: true;
}
export interface Send<in Message> {
  (message: Message): Action;
  readonly [SendTypeId]: true;
}

const owners = new WeakMap<object, symbol>();

export function createSend<Message>(owner: symbol): Send<Message>;
export function createSend<Message>(owner: symbol): (message: Message) => Message {
  // Action preserves the original message identity for the Effect UI dispatcher.
  return function send(message) {
    if (Predicate.isObject(message)) {
      assertActionOwner(owner, message);
      owners.set(message, owner);
    }
    return message;
  };
}

const assertActionOwnerImpl = <Message>(owner: symbol, message: Message): void => {
  if (Predicate.isObject(message)) {
    const recordedOwner = owners.get(message);
    if (recordedOwner !== undefined && recordedOwner !== owner) {
      // biome-ignore lint/plugin: Reject foreign messages synchronously at the update boundary.
      throw new Error("Action belongs to a different component");
    }
  }
};

export const assertActionOwner: {
  <Message>(message: Message): (owner: symbol) => void;
  <Message>(owner: symbol, message: Message): void;
} = Fn.dual(2, assertActionOwnerImpl);
