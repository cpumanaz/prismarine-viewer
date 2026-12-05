// Build textures/<v>.png + blocksStates/<v>.json from assets generated locally out of the official client jar
// (minecraft-jar-extractor image_names.js). They stay on this machine; nothing is redistributed.
// Usage: node viewer/prerender-local.js <version> <dir holding blocks_states.json, blocks_models.json, blocks/...>
const path = require('path')
const fs = require('fs-extra')
const { makeTextureAtlas } = require('./lib/atlas')
const { prepareBlocksStates } = require('./lib/modelsBuilder')
const loader = require('minecraft-assets/lib/loader')
const [version, dir] = process.argv.slice(2)
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
const assets = loader({ blocksTextures: read('blocks_textures.json'), itemsTextures: read('items_textures.json'), textureContent: read('texture_content.json'), blocksStates: read('blocks_states.json'), blocksModels: read('blocks_models.json') }, version)
assets.directory = path.resolve(dir) + '/'
for (const [k, v] of Object.entries(assets.blocksStates)) if (!v) delete assets.blocksStates[k] // blocks with no blockstate file
const pub = path.resolve(__dirname, '../public')
const atlas = makeTextureAtlas(assets)
fs.writeFileSync(path.join(pub, 'textures', version + '.png'), atlas.canvas.toBuffer('image/png'))
fs.writeFileSync(path.join(pub, 'blocksStates', version + '.json'), JSON.stringify(prepareBlocksStates(assets, atlas)))
fs.copySync(assets.directory, path.join(pub, 'textures', version), { overwrite: true })
console.log(`textures/${version}.png ${atlas.canvas.width}x${atlas.canvas.height}, ${Object.keys(assets.blocksStates).length} blockstates`)
// and its world bounds, which the browser looks up by version
const boundsFile = path.join(pub, 'worldBounds.json')
const bounds = fs.existsSync(boundsFile) ? JSON.parse(fs.readFileSync(boundsFile, 'utf8')) : {}
const chunk = new (require('prismarine-chunk')(version))()
bounds[version] = { minY: chunk.minY ?? 0, worldHeight: chunk.worldHeight ?? 256 }
fs.writeFileSync(boundsFile, JSON.stringify(bounds))
