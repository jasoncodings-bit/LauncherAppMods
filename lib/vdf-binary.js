// Parser for Steam's binary KeyValues format (shortcuts.vdf, appinfo-style blobs).
// Each entry: <type byte> <NUL-terminated key> <value>. A map ends with 0x08.
const T = { MAP: 0x00, STRING: 0x01, INT32: 0x02, FLOAT32: 0x03, PTR: 0x04, WSTRING: 0x05, COLOR: 0x06, UINT64: 0x07, END: 0x08, INT64: 0x0a, END_ALT: 0x0b };

function parseBinaryVdf(buf) {
  let i = 0;
  const cstr = () => {
    const end = buf.indexOf(0, i);
    if (end < 0) throw new Error('Unterminated string');
    const s = buf.toString('utf8', i, end);
    i = end + 1;
    return s;
  };
  const need = (n) => { if (i + n > buf.length) throw new Error('Unexpected end of data'); };

  const readMap = (depth) => {
    if (depth > 64) throw new Error('Too deeply nested');
    const obj = {};
    while (i < buf.length) {
      const type = buf[i++];
      if (type === T.END || type === T.END_ALT) return obj;
      let key = cstr();
      if (key === '__proto__') key = '_proto_'; // never let a key replace the object's prototype
      switch (type) {
        case T.MAP: obj[key] = readMap(depth + 1); break;
        case T.STRING: obj[key] = cstr(); break;
        case T.INT32: case T.PTR: case T.COLOR: need(4); obj[key] = buf.readInt32LE(i); i += 4; break;
        case T.FLOAT32: need(4); obj[key] = buf.readFloatLE(i); i += 4; break;
        case T.UINT64: need(8); obj[key] = buf.readBigUInt64LE(i).toString(); i += 8; break;
        case T.INT64: need(8); obj[key] = buf.readBigInt64LE(i).toString(); i += 8; break;
        case T.WSTRING: {
          let end = i;
          while (end + 1 < buf.length && (buf[end] || buf[end + 1])) end += 2;
          obj[key] = buf.toString('utf16le', i, end);
          i = end + 2;
          break;
        }
        default: throw new Error(`Unknown type 0x${type.toString(16)} at ${i}`);
      }
    }
    return obj; // tolerate a missing final terminator
  };
  return readMap(0);
}

module.exports = { parseBinaryVdf };
