import * as tiny from "./tiny";

/** Reads a property and a module, and calls one function. */
export function greet(cart: { size: number }): number {
  return cart.size + tiny.pong();
}
