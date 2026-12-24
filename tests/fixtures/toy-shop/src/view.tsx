import { Cart, open } from "./cart";
import { format } from "./money";

declare global {
  namespace JSX {
    interface IntrinsicElements {
      div: { title?: string; children?: unknown };
    }
    interface Element {}
  }
}

export function Price({ value }: { value: number }): JSX.Element {
  return <div title="price">{format(value)}</div>;
}

export const CartView = ({ cart }: { cart: Cart }): JSX.Element => (
  <div>
    <Price value={cart.total()} />
  </div>
);

export const demo = <CartView cart={open({ id: "a", price: 1 })} />;
