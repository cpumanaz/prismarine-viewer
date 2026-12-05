// prismarine-nbt compiles its (de)serialisers with eval() when loaded, which a CSP without 'unsafe-eval' refuses.
// The mesher never reads or writes NBT; keep the pure helpers, make the codecs fail loudly if ever reached.
const builder = {
  bool (value = 0) { return { type: 'byte', value } },
  short (value) { return { type: 'short', value } },
  byte (value) { return { type: 'byte', value } },
  string (value) { return { type: 'string', value } },
  comp (value, name = '') { return { type: 'compound', name, value } },
  int (value) { return { type: 'int', value } },
  float (value) { return { type: 'float', value } },
  double (value) { return { type: 'double', value } },
  long (value) { return { type: 'long', value } },
  list (value) { return { type: 'list', value } },
  byteArray (value = []) { return { type: 'byteArray', value } },
  shortArray (value = []) { return { type: 'shortArray', value } },
  intArray (value = []) { return { type: 'intArray', value } },
  longArray (value = []) { return { type: 'longArray', value } }
}
function simplify (data) {
  function transform (value, type) {
    if (type === 'compound') return Object.keys(value).reduce((acc, key) => { acc[key] = simplify(value[key]); return acc }, {})
    if (type === 'list') return value.value.map(v => transform(v, value.type))
    return value
  }
  return transform(data.value, data.type)
}
function equal (a, b) { return JSON.stringify(a) === JSON.stringify(b) }
const unavailable = (name) => () => { throw new Error(`prismarine-nbt.${name} is not available in the viewer worker`) }
module.exports = {
  simplify,
  equal,
  ...builder,
  writeUncompressed: unavailable('writeUncompressed'),
  parseUncompressed: unavailable('parseUncompressed'),
  parse: unavailable('parse'),
  parseAs: unavailable('parseAs'),
  hasBedrockLevelHeader: () => false,
  addTypesToCompiler: unavailable('addTypesToCompiler'),
  addTypesToInterpreter: unavailable('addTypesToInterpreter'),
  protos: {},
  TagType: {}
}
