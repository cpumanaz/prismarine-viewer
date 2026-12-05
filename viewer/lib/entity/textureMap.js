// Build time (Node): where each entity texture named in entities.json lives in a given asset set.
// entities.json carries the 1.16-era paths (textures/entity/steve, textures/entity/pig/pig, entity/cat/white);
// newer versions moved and renamed many of them (entity/player/wide/steve, entity/pig/pig_temperate,
// entity/cat/cat_white, entity/projectiles/arrow). An exact path wins; otherwise the file under entity/ that
// shares the most name parts with it, preferring the plain adult variant (temperate, wide, not baby).
const fs = require('fs')
const path = require('path')
const entities = require('./entities.json')

// renamed outright, so no name part matches
const RENAMED = {
  'entity/armorstand/wood': 'entity/armorstand/armorstand',
  'entity/cat/tuxedo': 'entity/cat/cat_black',
  'entity/cat/tuxedo_tame': 'entity/cat/cat_black',
  'entity/turtle/big_sea_turtle': 'entity/turtle/turtle',
  'misc/enchanted_item_glint': 'misc/enchanted_glint_item'
}
// words a newer name uses for the same thing
const SYNONYMS = { fur: 'wool' }
const tokens = (s) => s.replace(/^entity\//, '').split(/[/_]/).filter(Boolean).map(t => SYNONYMS[t] || t)
const PENALTY = { baby: 1, angry: 0.6, sleep: 0.6, tame: 0.4, overlay: 0.4, outer: 0.4, layer: 0.4, armor: 0.4, saddle: 0.4, collar: 0.4 }
const BONUS = { temperate: 0.3, wide: 0.2 }

function listPngs (dir, prefix = '') {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...listPngs(path.join(dir, e.name), rel))
    else if (e.name.endsWith('.png')) out.push(rel.slice(0, -4))
  }
  return out
}

// textureDir: public/textures/<version>. Returns { 'textures/entity/...': 'entity/...' | null }
function buildEntityTextureMap (textureDir) {
  const files = listPngs(path.join(textureDir, 'entity')).map(f => 'entity/' + f)
  const candidates = files.map(f => ({ f, t: tokens(f) }))
  const map = {}
  for (const def of Object.values(entities)) {
    for (const texture of Object.values(def.textures || {})) {
      if (map[texture] !== undefined) continue
      const want = texture.replace(/^textures\//, '')
      const exists = (rel) => fs.existsSync(path.join(textureDir, rel + '.png'))
      if (exists(want)) { map[texture] = want; continue }
      if (RENAMED[want] && exists(RENAMED[want])) { map[texture] = RENAMED[want]; continue }
      if (!want.startsWith('entity/')) {
        // items/ textures (thrown items): splash potions became one splash_potion sprite
        map[texture] = /^items\/potion_bottle_splash/.test(want) && exists('items/splash_potion') ? 'items/splash_potion' : null
        continue
      }
      if (/_none$/.test(want)) { map[texture] = null; continue } // "no markings", "no decor": no layer
      const wt = tokens(want)
      const key = tokens(want.split('/').pop())[0] // the name's first word must appear (pig, steve, white...)
      let best = null
      let bestScore = 0
      for (const { f, t } of candidates) {
        if (!t.includes(key)) continue
        let score = 0
        for (const w of new Set(wt)) if (t.includes(w)) score += 1
        for (const x of t) {
          if (wt.includes(x)) continue
          score -= 0.1 + (PENALTY[x] || 0) - (BONUS[x] || 0)
        }
        if (score > bestScore) { bestScore = score; best = f }
      }
      map[texture] = best
    }
  }
  return map
}

// write textures/<version>/entity_textures.json next to the version's textures
function writeEntityTextureMap (textureDir) {
  const map = buildEntityTextureMap(textureDir)
  fs.writeFileSync(path.join(textureDir, 'entity_textures.json'), JSON.stringify(map))
  return map
}

module.exports = { buildEntityTextureMap, writeEntityTextureMap }
