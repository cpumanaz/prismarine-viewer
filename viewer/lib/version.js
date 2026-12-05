const supportedVersions = ['1.8.8', '1.9.4', '1.10.2', '1.11.2', '1.12.2', '1.13.2', '1.14.4', '1.15.2', '1.16.1', '1.16.4', '1.17.1', '1.18.1', '1.19', '1.20.1', '1.21.1', '1.21.4', '26.1']
// asset sets built on this machine from the official client jar (viewer/prerender-local.js), never redistributed:
// LOCAL_ASSET_VERSIONS=26.3 at build time (webpack inlines it for the browser)
for (const v of (process.env.LOCAL_ASSET_VERSIONS || '').split(',').filter(Boolean)) supportedVersions.push(v)

const lastOfMajor = {}
for (const version of supportedVersions) {
  const major = toMajor(version)
  if (lastOfMajor[major]) {
    if (minor(lastOfMajor[major]) < minor(version)) {
      lastOfMajor[major] = version
    }
  } else {
    lastOfMajor[major] = version
  }
}

function compare (a, b) {
  const x = (a + '').split('.').map(Number)
  const y = (b + '').split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (x[i] || 0) - (y[i] || 0)
    if (d) return d
  }
  return 0
}

function toMajor (version) {
  const [a, b] = (version + '').split('.')
  return a + '.' + b
}

function minor (version) {
  const [, , c] = (version + '.0').split('.')
  return parseInt(c, 10)
}

function getVersion (version) {
  if (supportedVersions.indexOf(version) !== -1) return version
  const major = toMajor(version)
  if (lastOfMajor[major] === undefined) {
    // newer than every asset set we ship (e.g. 26.2, 26.3): the newest one that is not newer.
    // Block data still comes from the server's own version; only textures and models are snapped.
    const older = supportedVersions.filter(v => compare(v, version) <= 0)
    return older.length ? older[older.length - 1] : null
  }
  return lastOfMajor[toMajor(version)]
}

module.exports = { getVersion, supportedVersions }
