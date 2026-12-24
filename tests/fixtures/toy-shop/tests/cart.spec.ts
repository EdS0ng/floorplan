import { Cart, open, walk } from "../src/index";
import { withTax } from "../src/money";

const sample = () => ({ id: "a", price: 10 });

describe("Cart", () => {
  let cart: Cart;

  beforeEach(() => {
    cart = open(sample());
  });

  it("adds tax", () => {
    if (cart.total() !== withTax(10)) throw new Error("total");
  });

  it("walks items", () => {
    const seen: string[] = [];
    function record(id: string): void {
      seen.push(id);
    }
    walk(sample(), (item) => record(item.id));
  });
});
