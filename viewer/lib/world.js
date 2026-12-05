const Chunks = require('prismarine-chunk')
const mcData = require('minecraft-data')
const BitArray = require('prismarine-chunk/src/pc/common/BitArrayNoSpan')

function columnKey (x, z) {
  return `${x},${z}`
}

function posInChunk (pos) {
  pos = pos.floored()
  pos.x &= 15
  pos.z &= 15
  return pos
}

const { Vec3 } = require('vec3')
const cellVec = (c) => new Vec3(c.x, c.y, c.z)

function isCube (shapes) {
  if (!shapes || shapes.length !== 1) return false
  const shape = shapes[0]
  return shape[0] === 0 && shape[1] === 0 && shape[2] === 0 && shape[3] === 1 && shape[4] === 1 && shape[5] === 1
}

class World {
  constructor (version) {
    this.Chunk = Chunks(version)
    this.columns = {}
    this.blockCache = {}
    this.biomeCache = mcData(version).biomes
    // 0 before 1.18, -64 after — used by models.js to cull out-of-world faces
    this.minY = new this.Chunk().minY ?? 0
  }

  addColumn (x, z, json) {
    const chunk = this.Chunk.fromJson(json)
    this.columns[columnKey(x, z)] = chunk
    return chunk
  }

  removeColumn (x, z) {
    delete this.columns[columnKey(x, z)]
  }

  getColumn (x, z) {
    return this.columns[columnKey(x, z)]
  }

  setBlockStateId (pos, stateId) {
    const key = columnKey(Math.floor(pos.x / 16) * 16, Math.floor(pos.z / 16) * 16)

    const column = this.columns[key]
    // null column means chunk not loaded
    if (!column) return false

    column.setBlockStateId(posInChunk(pos.floored()), stateId)

    return true
  }

  // light sections that changed since the column loaded (worldView's lightUpdate): section i is the i-th light
  // section from the one below the world; sky and block are BitArray JSON, or null for none
  setColumnLight (x, z, sections) {
    const column = this.columns[columnKey(x, z)]
    if (!column || !column.skyLightSections || !column.blockLightSections) return false
    for (const { i, sky, block } of sections) {
      if (i < 0 || i >= column.skyLightSections.length) continue
      column.skyLightSections[i] = sky ? BitArray.fromJson(sky) : null
      column.blockLightSections[i] = block ? BitArray.fromJson(block) : null
    }
    return true
  }

  // [block light, sky light] at pos, from the column's own light data. A column not loaded reads as open sky.
  getLight (pos) {
    const column = this.columns[columnKey(Math.floor(pos.x / 16) * 16, Math.floor(pos.z / 16) * 16)]
    if (!column) return [0, 15]
    const loc = posInChunk(pos)
    return [column.getBlockLight(loc), column.getSkyLight(loc)]
  }

  // How far a ray from origin along dir (a unit vector) goes before it enters a block that stops a camera (one with
  // a collision box), up to maxDist; maxDist when nothing is in the way. A column not loaded stops nothing. A voxel
  // walk (Amanatides & Woo): each cell the ray crosses, in order.
  raycastDistance (origin, dir, maxDist) {
    const pos = { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) }
    const step = { x: Math.sign(dir.x), y: Math.sign(dir.y), z: Math.sign(dir.z) }
    const next = {}
    const delta = {}
    for (const a of ['x', 'y', 'z']) {
      delta[a] = dir[a] === 0 ? Infinity : Math.abs(1 / dir[a])
      next[a] = dir[a] === 0 ? Infinity : (dir[a] > 0 ? pos[a] + 1 - origin[a] : origin[a] - pos[a]) * delta[a]
    }
    let t = 0
    const cell = { x: 0, y: 0, z: 0 }
    while (t <= maxDist) {
      cell.x = pos.x; cell.y = pos.y; cell.z = pos.z
      const block = this.getBlock(cellVec(cell))
      if (block && block.boundingBox === 'block' && block.name !== 'water' && block.name !== 'lava') return Math.min(t, maxDist)
      const a = next.x < next.y ? (next.x < next.z ? 'x' : 'z') : (next.y < next.z ? 'y' : 'z')
      t = next[a]
      next[a] += delta[a]
      pos[a] += step[a]
    }
    return maxDist
  }

  getBlock (pos) {
    const key = columnKey(Math.floor(pos.x / 16) * 16, Math.floor(pos.z / 16) * 16)

    const column = this.columns[key]
    // null column means chunk not loaded
    if (!column) return null

    const loc = pos.floored()
    const locInChunk = posInChunk(loc)
    const stateId = column.getBlockStateId(locInChunk)

    if (!this.blockCache[stateId]) {
      const b = column.getBlock(locInChunk)
      b.isCube = isCube(b.shapes)
      this.blockCache[stateId] = b
    }

    const block = this.blockCache[stateId]
    block.position = loc
    block.biome = this.biomeCache[column.getBiome(locInChunk)]
    if (block.biome === undefined) {
      block.biome = this.biomeCache[1]
    }
    return block
  }
}

module.exports = { World }
