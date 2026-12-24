import { close, open } from './index';
import { Brush, mix } from './paint';

export function morning() {
  return open();
}

export function evening() {
  return close() + mix(1);
}

export function sunday() {
  return Brush.make();
}
