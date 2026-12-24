export class Brush {
  static make() {
    return new Brush();
  }

  dip() {
    return this.make();
  }

  make() {
    return 1;
  }
}

export function mix(a: string): string;
export function mix(a: number): number;
export function mix(a: unknown) {
  return a;
}
