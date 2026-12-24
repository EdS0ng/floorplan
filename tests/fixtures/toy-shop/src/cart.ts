import type { Item } from "./types";
import zero, { format, withTax as addTax } from "./money";
import * as money from "./money";

export class Cart {
  static count = 0;
  private items: Item[] = [];
  onChange = () => this.total();

  constructor(first?: Item) {
    if (first) this.add(first);
    Cart.count += 1;
  }

  get size(): number {
    return this.items.length;
  }

  add(item: Item): this {
    this.items.push(item);
    this.onChange();
    return this;
  }

  total(): number {
    const sum = (acc: number, item: Item) => acc + item.price;
    return addTax(this.items.reduce(sum, zero()));
  }

  label(): string {
    return "🛒é" + format(this.total()) + money.format(money.parse("1"));
  }
}

export function open(item: Item): Cart {
  return new Cart(item);
}

export class Bag extends Cart {
  override total(): number {
    return super.total() + this.size;
  }
}

export const makeBag = () => new Bag();

export const handlers = {
  add: (cart: Cart, item: Item) => cart.add(item),
  clear() {
    return open({ id: "x", price: 0 });
  },
};

export const callbacks = { open, format };
