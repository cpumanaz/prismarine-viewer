// The mesher never validates protocol schemas, and protodef-validator compiles ajv schemas with new Function(),
// which a CSP without 'unsafe-eval' refuses. Every method is a no-op.
module.exports = class Validator {
  constructor () { return new Proxy(this, { get: (t, k) => k in t ? t[k] : () => {} }) }
}
