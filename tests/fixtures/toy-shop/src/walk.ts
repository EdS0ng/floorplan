import type { Cart } from "./cart";
import { Status, type Item, type Visitor } from "./types";

export function walk(item: Item, visit: Visitor): void {
  visit(item);
  for (const child of item.children ?? []) walk(child, visit);
}

export function isOpen(status: Status): boolean {
  return status === Status.Open;
}

export function describeCart(cart: Cart): string {
  return cart.label();
}
