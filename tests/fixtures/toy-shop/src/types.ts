export interface Item {
  id: string;
  price: number;
  children?: Item[];
}

export type Visitor = (item: Item) => void;

export enum Status {
  Open,
  Closed,
}
