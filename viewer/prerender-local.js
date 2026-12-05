// Build a version's textures, blockstates and item index from the official client jar, on this machine.
//
//   node viewer/prerender-local.js 26.3        then build with  LOCAL_ASSET_VERSIONS=26.3 npx webpack
//
// The jar is downloaded from Mojang (checked against the sha1 Mojang publishes) into local-assets/<version>/,
// and what the viewer serves is written to public/textures/<version>*, public/blocksStates/<version>.json and
// public/worldBounds.json. All of them are git-ignored: nothing Mojang-owned is committed or published with the
// package; each install generates its own. minecraft-assets (the shipped 26.1 set) is not needed for this.
const crypto = require('crypto')
const fs = require('fs')
const https = require('https')
const path = require('path')
const zlib = require('zlib')
const { makeTextureAtlas } = require('./lib/atlas')
const { prepareBlocksStates } = require('./lib/modelsBuilder')
const { writeEntityTextureMap } = require('./lib/entity/textureMap')

const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
const ROOT = path.resolve(__dirname, '..')

function get (url) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) return resolve(get(res.headers.location))
      if (res.statusCode !== 200) return reject(new Error(`${url}: HTTP ${res.statusCode}`))
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve(Buffer.concat(chunks)))
    }).on('error', reject)
  })
}

async function clientJar (version, cacheDir) {
  const jarPath = path.join(cacheDir, 'client.jar')
  const manifest = JSON.parse(await get(MANIFEST))
  const entry = manifest.versions.find(v => v.id === version)
  if (!entry) throw new Error(`Mojang's manifest has no version ${version}`)
  const { downloads } = JSON.parse(await get(entry.url))
  const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex')
  if (fs.existsSync(jarPath) && sha1(fs.readFileSync(jarPath)) === downloads.client.sha1) return fs.readFileSync(jarPath)
  console.log(`downloading the ${version} client jar (${Math.round(downloads.client.size / 1e6)} MB)`)
  const jar = await get(downloads.client.url)
  if (sha1(jar) !== downloads.client.sha1) throw new Error('client jar sha1 does not match the manifest')
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.writeFileSync(jarPath, jar)
  return jar
}

// The entries of a zip whose name passes keep(), as { name: Buffer }. Stored and deflated entries only, no zip64:
// enough for a client jar, without an unzip dependency.
function unzip (buf, keep) {
  let eocd = buf.length - 22
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--
  if (eocd < 0) throw new Error('not a zip file')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const files = {}
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/') || !keep(name)) continue
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(start, start + size)
    files[name] = method === 0 ? data : zlib.inflateRawSync(data)
  }
  return files
}

// The first texture an item definition (assets/minecraft/items/*.json, 1.21.4+) ends up drawing, as the
// minecraft-assets items_textures.json records it, for dropped items (entity/Item.js).
function itemTexture (ref, models, items, depth = 0) {
  if (!ref || depth > 16) return null
  if (typeof ref === 'string') {
    const name = ref.replace(/^minecraft:/, '')
    const model = models[name]
    if (!model) return null
    const textures = model.textures || {}
    const first = textures.layer0 ?? textures[Object.keys(textures)[0]]
    if (first) return typeof first === 'object' ? first.sprite : first
    if (model.parent && !model.parent.startsWith('builtin/')) return itemTexture(model.parent, models, items, depth + 1)
    return null
  }
  switch (ref.type) {
    case 'minecraft:model': return itemTexture(ref.model, models, items, depth + 1)
    case 'minecraft:special': return itemTexture(ref.base, models, items, depth + 1)
    case 'minecraft:composite': return itemTexture(ref.models?.[0], models, items, depth + 1)
    case 'minecraft:select': return itemTexture(ref.fallback ?? ref.cases?.[0]?.model, models, items, depth + 1)
    case 'minecraft:condition': return itemTexture(ref.on_false, models, items, depth + 1)
    case 'minecraft:range_dispatch': return itemTexture(ref.fallback ?? ref.entries?.[0]?.model, models, items, depth + 1)
    default: return null
  }
}

async function main () {
  const version = process.argv[2]
  if (!version) throw new Error('usage: node viewer/prerender-local.js <version>')
  const mcData = require('minecraft-data')(version)
  if (!mcData) throw new Error(`minecraft-data does not know ${version}`)
  const cacheDir = path.join(ROOT, 'local-assets', version)
  const files = unzip(await clientJar(version, cacheDir), name => name.startsWith('assets/minecraft/'))
  const json = (name) => JSON.parse(files[name].toString('utf8'))
  const under = (dir) => Object.keys(files).filter(n => n.startsWith(dir))

  // textures, laid out as minecraft-assets does (block -> blocks, item -> items); .mcmeta files carry animation
  const texDir = path.join(cacheDir, 'textures')
  fs.rmSync(texDir, { recursive: true, force: true })
  for (const name of under('assets/minecraft/textures/')) {
    const rel = name.slice('assets/minecraft/textures/'.length).replace(/^block\//, 'blocks/').replace(/^item\//, 'items/')
    fs.mkdirSync(path.join(texDir, path.dirname(rel)), { recursive: true })
    fs.writeFileSync(path.join(texDir, rel), files[name])
  }

  const blocksModels = {}
  for (const name of under('assets/minecraft/models/block/')) blocksModels[path.basename(name, '.json')] = json(name)
  const models = {} // block/x and item/x, for item textures
  for (const name of under('assets/minecraft/models/')) models[name.slice('assets/minecraft/models/'.length, -'.json'.length)] = json(name)
  const blocksStates = {}
  for (const block of mcData.blocksArray) {
    const file = `assets/minecraft/blockstates/${block.name}.json`
    if (files[file]) blocksStates[block.name] = json(file)
  }
  const missing = mcData.blocksArray.filter(b => !blocksStates[b.name] && !b.name.endsWith('air')).map(b => b.name)
  if (missing.length) console.warn(`no blockstate in the jar for: ${missing.join(' ')}`)

  const assets = { blocksStates, blocksModels, directory: texDir + '/', version }
  const pub = path.join(ROOT, 'public')
  for (const dir of ['textures', 'blocksStates']) fs.mkdirSync(path.join(pub, dir), { recursive: true })
  const atlas = makeTextureAtlas(assets)
  fs.writeFileSync(path.join(pub, 'textures', version + '.png'), atlas.canvas.toBuffer('image/png'))
  fs.writeFileSync(path.join(pub, 'blocksStates', version + '.json'), JSON.stringify(prepareBlocksStates(assets, atlas)))
  fs.rmSync(path.join(pub, 'textures', version), { recursive: true, force: true })
  fs.cpSync(texDir, path.join(pub, 'textures', version), { recursive: true })
  writeEntityTextureMap(path.join(pub, 'textures', version)) // where entities.json's textures are in this set

  const itemsTextures = mcData.itemsArray.map(item => {
    const file = `assets/minecraft/items/${item.name}.json`
    const texture = files[file] ? itemTexture(json(file).model, models) : null
    // the shape entity/Item.js expects: 'minecraft:block/x' for block sprites, 'items/x' for item ones
    return { name: item.name, model: item.name, texture: texture && texture.replace(/^(minecraft:)?item\//, 'items/') }
  })
  fs.writeFileSync(path.join(pub, 'textures', version, 'items_textures.json'), JSON.stringify(itemsTextures))

  // the browser looks world bounds up by version
  const boundsFile = path.join(pub, 'worldBounds.json')
  const bounds = fs.existsSync(boundsFile) ? JSON.parse(fs.readFileSync(boundsFile, 'utf8')) : {}
  const chunk = new (require('prismarine-chunk')(version))()
  bounds[version] = { minY: chunk.minY ?? 0, worldHeight: chunk.worldHeight ?? 256 }
  fs.writeFileSync(boundsFile, JSON.stringify(bounds))

  console.log(`${version}: atlas ${atlas.canvas.width}x${atlas.canvas.height}, ${Object.keys(blocksStates).length} blockstates, ` +
    `${itemsTextures.filter(i => i.texture).length}/${itemsTextures.length} item textures; now build with LOCAL_ASSET_VERSIONS=${version}`)
}

main().catch(err => { console.error(err.message); process.exit(1) })
