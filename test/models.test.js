/* eslint-env jest */
const { Vec3 } = require('vec3')
const { getSectionGeometry } = require('../viewer/lib/models')

// A minimal resolved cube model (textures already atlas-resolved to {u,v,su,sv}), no cullface so it needs no neighbours.
function cubeModel () {
  const texture = { u: 0, v: 0, su: 1, sv: 1 }
  const faces = {}
  for (const face of ['down', 'up', 'north', 'south', 'west', 'east']) faces[face] = { texture }
  return { ao: false, textures: { particle: texture }, elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces }] }
}

function fakeBlock (name, pos) {
  return {
    name,
    position: pos,
    biome: { name: 'plains' },
    isCube: true,
    transparent: false,
    type: 1,
    getProperties: () => ({})
  }
}

// A world with a single block of `name` at the section origin, air everywhere else.
function worldWith (name) {
  return {
    getBlock (pos) {
      const isOrigin = pos.x === 0 && pos.y === 0 && pos.z === 0
      return fakeBlock(isOrigin ? name : 'air', new Vec3(pos.x, pos.y, pos.z))
    }
  }
}

const blocksStates = {
  oak_stairs: { variants: { normal: { model: cubeModel() } } },
  air: { variants: { normal: { model: cubeModel() } } },
  cave_air: { variants: { normal: { model: cubeModel() } } },
  void_air: { variants: { normal: { model: cubeModel() } } }
}

describe('getModelVariants air-name matching', () => {
  // Regression: `block.name.includes('air')` also matched "stairs" (st-air-s), hiding every *_stairs block.
  test('a *_stairs block is rendered (not skipped as air)', () => {
    const geo = getSectionGeometry(0, 0, 0, worldWith('oak_stairs'), blocksStates)
    expect(geo.positions.length).toBeGreaterThan(0)
  })

  test('the air blocks are still skipped', () => {
    for (const name of ['air', 'cave_air', 'void_air']) {
      expect(getSectionGeometry(0, 0, 0, worldWith(name), blocksStates).positions.length).toBe(0)
    }
  })
})

describe('water in a waterlogged cell', () => {
  const water = { u: 0.5, v: 0, su: 0.1, sv: 0.1 }
  const states = { ...blocksStates, water: { variants: { '': { model: { textures: { particle: water }, elements: [], ao: true } } } } }
  // the stairs at the origin (waterlogged or not), water at x = 1, air everywhere else
  function pool (waterlogged) {
    return {
      getLight: () => [0, 15],
      getBlock (pos) {
        const at = (x) => pos.x === x && pos.y === 0 && pos.z === 0
        const name = at(0) ? 'oak_stairs' : at(1) ? 'water' : 'air'
        const b = fakeBlock(name, new Vec3(pos.x, pos.y, pos.z))
        b.isCube = false // stairs are no full cube: water beside them shows its face
        b.transparent = name !== 'oak_stairs'
        b.metadata = 0
        if (name === 'oak_stairs') b.getProperties = () => ({ waterlogged })
        return b
      }
    }
  }
  // the water quads: the transparent ones, after the block's own, with the water texture's u
  const waterQuads = (geo) => {
    const quads = []
    for (let v = 0; v < geo.uvs.length / 2; v += 4) if (geo.uvs[v * 2] >= 0.5 && geo.uvs[v * 2] <= 0.6) quads.push([geo.normals[v * 3], geo.normals[v * 3 + 1], geo.normals[v * 3 + 2], geo.positions[v * 3] + 8])
    return quads
  }

  test('a waterlogged block has water drawn in its cell, with no face against the water beside it', () => {
    const quads = waterQuads(getSectionGeometry(0, 0, 0, pool(true), states))
    const inCell = quads.filter(([, , , x]) => x <= 1) // the faces of the stairs' cell (x 0..1)
    expect(inCell.length).toBeGreaterThan(0)
    expect(inCell.some(([nx, ny, nz, x]) => nx === 1 && x === 1 && ny === 0 && nz === 0)).toBe(false) // no face between the two waters
  })

  test('without waterlogged=true the cell is dry, and the water beside it shows its face toward it', () => {
    const quads = waterQuads(getSectionGeometry(0, 0, 0, pool(false), states))
    expect(quads.filter(([, , , x]) => x < 1).length).toBe(0)
    expect(quads.some(([nx]) => nx === -1)).toBe(true)
  })
})
