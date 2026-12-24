// floorplan SCIP reader (fp2): the few fields of a SCIP index that call links need, read by hand because the skill
// has no dependencies. SCIP is the index format of scip-typescript, and it is protobuf. The field numbers are from
// scip.proto (github.com/scip-code/scip).
//
// readIndex(bytes)  { tool, version, documents: [{ path, occurrences: [{ symbol, definition, range }] }] }
//   range     [first line, column, last line, column], from 0, the end not included, columns in UTF-16 units
//   Left out: occurrences with no place in the file, and symbols that mean something in one file only ("local 12").
//
// An index is input like any other: every length is checked before it is used, every read moves forward, and what is
// kept is counted. Anything that doesn't fit ends in a ScipError, never in a wrong reading. A `path` is only text
// to compare with the paths on the map. Nothing may open a file by it.

/** Bigger ones are not read. A real index is a few megabytes for a mid-sized project. */
export const MAX_INDEX_BYTES = 200 * 1024 * 1024;
/** What is kept in memory, at most. A symbol's name can be long, but not this long. */
export const LIMITS = { documents: 200_000, occurrences: 4_000_000, symbol: 20_000 };
const DEFINITION = 0x1; // the bit in symbol_roles
const VARINT = 0, FIXED64 = 1, BYTES = 2, FIXED32 = 5; // how a field is written

export class ScipError extends Error {}
const bad = (what) => new ScipError(`the index can't be read: ${what}`);

const decoder = new TextDecoder();

/** Goes through one message: calls visit(field, wire, value) with a number, or with the bytes of a longer field. */
function eachField(buf, visit) {
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let i = 0, unit = 1; i < 10; i++, unit *= 128) {
      if (at >= buf.length) throw bad('it ends in the middle of a number');
      const b = buf[at++];
      value += (b & 0x7f) * unit;
      if (b < 0x80) return value;
    }
    throw bad('a number is too long');
  };
  const skip = (n) => {
    if (n > buf.length - at) throw bad('it ends in the middle of a field');
    at += n;
  };
  while (at < buf.length) {
    const tag = varint(), field = Math.floor(tag / 8), wire = tag % 8;
    if (field < 1 || field > 536870911) throw bad(`there is no field ${field}`);
    if (wire === VARINT) visit(field, wire, varint());
    else if (wire === BYTES) {
      const size = varint(), from = at;
      skip(size);
      visit(field, wire, buf.subarray(from, at));
    } else if (wire === FIXED64) skip(8);
    else if (wire === FIXED32) skip(4);
    else throw bad(`field ${field} is written in an unknown way`);
  }
}

/** Fails when a field that is read is written as another type than the schema says. */
const expect = (wire, wanted, name) => { if (wire !== wanted) throw bad(`${name} has the wrong type`); };
const text = (wire, value, name) => { expect(wire, BYTES, name); return decoder.decode(value); };

/** A number of a range. A negative one takes ten bytes, and is far over this. */
const position = (n) => { if (n > 0x7fffffff) throw bad('a range has an impossible number'); return n; };

/** `repeated int32 range`: all in one field, or one field for each number. `into` never grows past four. */
function addNumbers(into, wire, value) {
  const add = (n) => { if (into.length === 4) throw bad('a range has more than four numbers'); into.push(position(n)); };
  if (wire === VARINT) return add(value);
  expect(wire, BYTES, 'a range');
  let n = 0, unit = 1;
  for (const b of value) {
    n += (b & 0x7f) * unit;
    if (b >= 0x80) { unit *= 128; if (unit > 2 ** 63) throw bad('a number is too long'); continue; }
    add(n);
    n = 0; unit = 1;
  }
  if (unit > 1) throw bad('it ends in the middle of a number');
}

/** SingleLineRange (3 numbers) or MultiLineRange (4): one field for each, and a zero is left out. */
function typedRange(wire, value, size) {
  expect(wire, BYTES, 'a range');
  const out = new Array(size).fill(0);
  eachField(value, (field, w, n) => { if (field <= size) { expect(w, VARINT, 'a range'); out[field - 1] = position(n); } });
  return out;
}

/** Three numbers are a range on one line: line, column, column. */
function fullRange(r) {
  if (r.length < 3) throw bad('a range has fewer than three numbers');
  const out = r.length === 3 ? [r[0], r[1], r[0], r[2]] : r;
  if (out[2] < out[0] || (out[2] === out[0] && out[3] < out[1])) throw bad('a range ends before it starts');
  return out;
}

/** One occurrence, or null when it is one of those left out. */
function readOccurrence(buf) {
  let symbol = null, roles = 0, typed = null;
  const plain = [];
  eachField(buf, (field, wire, value) => {
    if (field === 1) addNumbers(plain, wire, value);
    else if (field === 2) { expect(wire, BYTES, 'a symbol'); symbol = value; }
    else if (field === 3) { expect(wire, VARINT, 'a role'); roles = value; }
    else if (field === 8) typed = typedRange(wire, value, 3);
    else if (field === 9) typed = typedRange(wire, value, 4);
  });
  const range = typed ?? plain; // the typed one wins when there are both
  if (!symbol?.length || symbol.length > LIMITS.symbol || !range.length) return null;
  const name = decoder.decode(symbol);
  return name.startsWith('local ') ? null : { symbol: name, definition: roles % 2 === DEFINITION, range: fullRange(range) };
}

export function readIndex(bytes) {
  if (bytes.length > MAX_INDEX_BYTES) throw bad(`it is over ${MAX_INDEX_BYTES / 1024 / 1024} MB`);
  const out = { tool: '', version: '', documents: [] };
  let metadata = false, kept = 0;
  eachField(bytes, (field, wire, value) => {
    if (field === 1) {
      expect(wire, BYTES, 'the metadata');
      metadata = true;
      eachField(value, (f, w, v) => {
        if (f !== 2) return;
        expect(w, BYTES, 'the tool');
        eachField(v, (g, x, y) => { if (g === 1) out.tool = text(x, y, 'the tool'); else if (g === 2) out.version = text(x, y, 'the version'); });
      });
    } else if (field === 2) {
      expect(wire, BYTES, 'a document');
      if (out.documents.length === LIMITS.documents) throw bad(`it has more than ${LIMITS.documents} files`);
      const doc = { path: '', occurrences: [] };
      eachField(value, (f, w, v) => {
        if (f === 1) doc.path = text(w, v, 'a path');
        else if (f === 2) {
          expect(w, BYTES, 'an occurrence');
          const o = readOccurrence(v);
          if (!o) return;
          if (++kept > LIMITS.occurrences) throw bad(`it has more than ${LIMITS.occurrences} occurrences`);
          doc.occurrences.push(o);
        }
      });
      out.documents.push(doc);
    }
  });
  if (!metadata) throw bad('it has no metadata, so it is not a SCIP index');
  return out;
}
