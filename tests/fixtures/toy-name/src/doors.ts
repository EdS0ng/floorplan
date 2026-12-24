export function open() {
  return latch() + 1;
}

export function close() {
  return 0;
}

function latch() {
  return 1;
}
