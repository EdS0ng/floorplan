// Currency helpers.
export const TAX = 0.2;

/** Adds tax to a net price. */
export function withTax(net: number): number {
  return round(net * (1 + TAX));
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export const format = (value: number): string => "$" + round(value).toFixed(2);

export function parse(value: string): number;
export function parse(value: number): number;
export function parse(value: string | number): number {
  return typeof value === "number" ? value : Number(value);
}

export default function zero(): number {
  return 0;
}
