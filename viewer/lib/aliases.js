// Stand-ins for blocks newer than the newest minecraft-assets set (26.1): Minecraft 26.2 and 26.3 add 118 blocks
// and remove none. Each entry names an existing block whose blockstate (shape, rotations, variants) the new block
// borrows; `texture` swaps every texture of the borrowed models for one existing texture.
// applyAliases(assets) adds them to the assets in place, before the atlas and blockstates are built; an entry is
// skipped when the assets already have the block (a newer minecraft-assets) or lack its template.

const COLOURS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']

// name -> { like, texture? }
const ALIASES = {}
const like = (name, template, texture) => { ALIASES[name] = texture ? { like: template, texture } : { like: template } }

// 64 wool and concrete stairs and slabs: the oak stair/slab shapes, the colour's own texture
for (const c of COLOURS) {
  for (const mat of ['wool', 'concrete']) {
    like(`${c}_${mat}_stairs`, 'oak_stairs', `${c}_${mat}`)
    like(`${c}_${mat}_slab`, 'oak_slab', `${c}_${mat}`)
  }
}

// the poplar wood set: birch, the nearest pale wood. The three leaf colours are tinted in models.js (EXTRA_TINTS).
for (const part of ['planks', 'sapling', 'log', 'wood', 'shelf', 'sign', 'wall_sign', 'hanging_sign', 'wall_hanging_sign',
  'pressure_plate', 'trapdoor', 'button', 'stairs', 'slab', 'fence_gate', 'fence', 'door']) like(`poplar_${part}`, `birch_${part}`)
like('stripped_poplar_log', 'stripped_birch_log')
like('stripped_poplar_wood', 'stripped_birch_wood')
like('potted_poplar_sapling', 'potted_birch_sapling')
for (const c of ['red', 'orange', 'yellow']) like(`${c}_poplar_leaves`, 'birch_leaves')

// sulfur (yellow) and cinnabar (red) stone families: flat colour for the raw and polished stone, real brick
// textures of the same hue for the bricks (end stone bricks, red nether bricks), sandstone for the chiseled block
const stone = (name, tex) => {
  like(name, 'stone', tex); like(`${name}_slab`, 'stone_slab', tex); like(`${name}_stairs`, 'stone_stairs', tex); like(`${name}_wall`, 'cobblestone_wall', tex)
}
stone('sulfur', 'yellow_terracotta')
stone('polished_sulfur', 'yellow_concrete')
like('sulfur_bricks', 'end_stone_bricks')
for (const s of ['slab', 'stairs', 'wall']) like(`sulfur_brick_${s}`, `end_stone_brick_${s}`)
like('chiseled_sulfur', 'chiseled_sandstone')
like('potent_sulfur', 'stone', 'yellow_concrete_powder')
like('sulfur_spike', 'pointed_dripstone')
stone('cinnabar', 'red_terracotta')
stone('polished_cinnabar', 'red_concrete')
like('cinnabar_bricks', 'red_nether_bricks')
for (const s of ['slab', 'stairs', 'wall']) like(`cinnabar_brick_${s}`, `red_nether_brick_${s}`)
like('chiseled_cinnabar', 'chiseled_red_sandstone')

// the rest
like('straw_bed', 'yellow_bed')
like('red_shrub', 'dead_bush')
like('shelf_mushroom', 'brown_mushroom')

const short = (name) => name.replace(/^minecraft:/, '').replace(/^block\//, '')
const clone = (o) => JSON.parse(JSON.stringify(o))

// every texture variable a model (or a parent) defines or references
function textureKeys (models, name, out = new Set()) {
  const m = models[short(name)]
  if (!m) return out
  for (const k in (m.textures || {})) out.add(k)
  for (const e of (m.elements || [])) {
    for (const f of Object.values(e.faces || {})) if (typeof f.texture === 'string' && f.texture[0] === '#') out.add(f.texture.slice(1))
  }
  if (m.parent) textureKeys(models, m.parent, out)
  return out
}

function applyAliases (assets, aliases = ALIASES) {
  const states = assets.blocksStates
  const models = assets.blocksModels
  const added = []
  for (const [name, { like: template, texture }] of Object.entries(aliases)) {
    if (states[name] || !states[template]) continue
    const state = clone(states[template])
    if (texture) {
      // a child model per borrowed model, overriding all its texture variables
      const retexture = (v) => {
        for (const variant of [].concat(v)) {
          const base = short(variant.model)
          const child = `${name}__${base}`
          if (!models[child]) {
            const textures = {}
            for (const k of textureKeys(models, base)) textures[k] = 'block/' + texture
            models[child] = { parent: 'block/' + base, textures }
          }
          variant.model = 'block/' + child
        }
      }
      if (state.variants) Object.values(state.variants).forEach(retexture)
      if (state.multipart) state.multipart.forEach(part => retexture(part.apply))
    }
    states[name] = state
    added.push(name)
  }
  return added
}

module.exports = { ALIASES, applyAliases }
