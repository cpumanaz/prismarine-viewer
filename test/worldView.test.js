/**
 * @jest-environment node
 */
/* eslint-env jest */

const EventEmitter = require('events')
const { Vec3 } = require('vec3')
const { WorldView } = require('../viewer/lib/worldView')

// A world whose getColumnAt stays pending until the test resolves it, so a load can be left in
// flight while the column is unloaded or the world is replaced.
function deferredWorld (name) {
  const pending = []
  return {
    pending,
    getColumnAt () {
      return new Promise(resolve => pending.push(() => resolve({ toJson: () => name })))
    }
  }
}

function setup () {
  const oldWorld = deferredWorld('old')
  const bot = new EventEmitter()
  bot.username = 'bot'
  bot.entities = {}
  bot.world = oldWorld
  const view = new WorldView(oldWorld, 4, new Vec3(0, 0, 0))
  const events = []
  view.on('loadChunk', ({ x, z, chunk }) => events.push(['load', x, z, chunk]))
  view.on('unloadChunk', ({ x, z }) => events.push(['unload', x, z]))
  view.listenToBot(bot)
  return { bot, view, events, oldWorld }
}

const pos = new Vec3(0, 0, 0)
const flush = () => new Promise(resolve => setImmediate(resolve))

describe('WorldView in-flight chunk loads', () => {
  it('drops a load that finishes after its column was unloaded', async () => {
    const { bot, view, events, oldWorld } = setup()
    bot.emit('chunkColumnLoad', pos)
    bot.emit('chunkColumnUnload', pos)
    oldWorld.pending[0]()
    await flush()
    expect(events).toEqual([['unload', 0, 0]])
    expect(view.loadedChunks['0,0']).toBeUndefined()
  })

  it('drops a load from the world the bot left across a transfer', async () => {
    const { bot, view, events, oldWorld } = setup()
    bot.emit('chunkColumnLoad', pos)
    bot.emit('chunkColumnUnload', pos)
    const newWorld = deferredWorld('new')
    bot.world = newWorld
    bot.emit('login')
    bot.emit('chunkColumnLoad', pos)
    newWorld.pending[0]()
    oldWorld.pending[0]()
    await flush()
    expect(events).toEqual([['unload', 0, 0], ['load', 0, 0, 'new']])
    expect(view.loadedChunks['0,0']).toBe(true)
  })

  it('drops a load that was superseded by a newer load of the same column', async () => {
    const { bot, events, oldWorld } = setup()
    bot.emit('chunkColumnLoad', pos)
    bot.emit('chunkColumnLoad', pos)
    oldWorld.pending[1]()
    oldWorld.pending[0]()
    await flush()
    expect(events).toEqual([['load', 0, 0, 'old']])
  })

  it('still loads a column when nothing intervenes', async () => {
    const { bot, view, events, oldWorld } = setup()
    bot.emit('chunkColumnLoad', pos)
    oldWorld.pending[0]()
    await flush()
    expect(events).toEqual([['load', 0, 0, 'old']])
    expect(view.loadedChunks['0,0']).toBe(true)
  })
})

describe('poseState and light sections', () => {
  const { poseState } = require('../viewer/lib/worldView')
  const registry = { entitiesByName: { player: { metadataKeys: ['shared_flags', 'air_supply', 'custom_name', 'custom_name_visible', 'silent', 'no_gravity', 'pose'] } } }
  const block = (name, props = {}) => ({ name, getProperties: () => props })

  it('reads the pose by its metadata key, and in water from a waterlogged or always-wet block', () => {
    const bot = { registry, blockAt: (p) => p.y < 1 ? block('oak_slab', { waterlogged: true }) : block('air') }
    const e = { name: 'player', position: new Vec3(0, 0, 0), height: 1.8, metadata: { 6: 3 } }
    expect(poseState(bot, e)).toEqual({ pose: 'swimming', water: true })
    e.metadata[6] = 5
    bot.blockAt = () => block('air')
    expect(poseState(bot, e)).toEqual({ pose: 'crouching', water: false })
    bot.blockAt = () => block('kelp_plant')
    expect(poseState(bot, e).water).toBe(true)
  })

  it('lays a sleeper with its feet down the bed (away from the head its facing points to)', () => {
    const bot = { registry: { entitiesByName: {} }, blockAt: (p) => p.x === 5 ? block('red_bed', { facing: 'north' }) : block('air') }
    const e = { name: 'player', position: new Vec3(5, 0, 5), yaw: 1, metadata: { 6: 2, 14: { x: 5, y: 0, z: 5 } } }
    const s = poseState(bot, e)
    expect(s.pose).toBe('sleeping')
    expect(Math.cos(s.bedYaw)).toBeCloseTo(-1) // the feet to the south: yaw PI faces +z
    expect(Math.sin(s.bedYaw)).toBeCloseTo(0)
  })

  it('sends a column only the light sections that changed since it was sent', () => {
    const section = (v) => ({ data: new Uint32Array(512).fill(v), toJson: () => JSON.stringify({ v }) })
    const column = { minY: 0, skyLightSections: [section(1), section(2), section(3)], blockLightSections: [null, null, null] }
    const bot = { world: { getColumn: () => column } }
    const view = new WorldView({}, 4, new Vec3(0, 0, 0))
    view.bot = bot
    const sent = []
    view.on('lightUpdate', (u) => sent.push(u))
    view.lightSent['0,0'] = { sky: column.skyLightSections.map(() => 0), block: [0, 0, 0] }
    view.queueLight(0, 0, null)
    view.flushLight() // first look: every section differs from the zeros recorded
    column.skyLightSections[1] = section(9) // a block dug out: one section's light changes
    view.queueLight(0, 0, null)
    view.flushLight()
    view.queueLight(0, 0, null)
    view.flushLight() // nothing changed: nothing sent
    clearTimeout(view.lightTimer)
    expect(sent.map(u => u.sections.map(s => s.i))).toEqual([[0, 1, 2], [1]])
    expect(sent[1]).toEqual({ x: 0, z: 0, sections: [{ i: 1, sky: '{"v":9}', block: null }] })
  })
})
