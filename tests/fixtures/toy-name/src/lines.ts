import { mix } from './paint';
// a line separator, pasted in here: and what came after it
export function first() { return mix(1); }
export function second() { return first(); }
export function third() { return second(); }
