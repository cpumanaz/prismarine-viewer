const { spiral, ViewRect, chunkPos } = require('./simpleUtils')
const { Vec3 } = require('vec3')
const EventEmitter = require('events')

// Skin and cape texture URLs of a player entity (textures.minecraft.net on
// online-mode servers); nothing for other entities or players without skin data
function playerSkin (bot, e) {
  const skinData = e.username !== undefined && bot.players[e.username]?.skinData
  if (!skinData) return { skinModel: defaultSkinModel(e.uuid) }
  return { skin: skinData.url, skinModel: skinData.model, cape: skinData.capeUrl }
}

// Vanilla's DefaultPlayerSkin: a player without skin data is Alex when the Java hashCode of
// their UUID is odd, which is the xor of the lowest bit of each 32-bit quarter.
function defaultSkinModel (uuid) {
  if (typeof uuid !== 'string') return undefined
  const hex = uuid.replace(/-/g, '')
  if (hex.length !== 32) return undefined
  const odd = [7, 15, 23, 31].reduce((acc, i) => acc ^ parseInt(hex[i], 16), 0) & 1
  return odd ? 'slim' : undefined
}

// A dropped item's stack lives in the entity's metadata, keyed by the raw metadata index.
function droppedItemName (registry, entity) {
  if (entity.name !== 'item' || !entity.metadata) return undefined
  const keys = registry.entitiesByName?.item?.metadataKeys
  const slots = keys ? [entity.metadata[keys.indexOf('item')]] : Object.values(entity.metadata)
  for (const slot of slots) {
    if (!slot || typeof slot !== 'object') continue
    if (slot.present === false || slot.itemCount === 0) continue
    const id = slot.itemId ?? slot.blockId
    if (id === undefined || id < 0) continue
    return registry.items[id]?.name
  }
}

// [block light, sky light] where an entity is (its middle), so the viewer lights it like the blocks around it
function lightAt (bot, e) {
  try {
    const p = e.position.offset(0, (e.height || 0) / 2, 0).floored()
    return [bot.world.getBlockLight(p) ?? 0, bot.world.getSkyLight(p) ?? 15]
  } catch {
    return undefined
  }
}

// the time and place, for the sky and for how much sky light counts
// with the length of a game tick in ms (the server's tick rate, as mineflayer measures it; 20 TPS when unknown),
// so the browser runs animations in game ticks; a frozen server (/tick freeze) stops them
function timePacket (bot) {
  const msPerTick = bot.tickFrozen ? Infinity : (typeof bot.msPerTick === 'function' ? bot.msPerTick() : 1000 / (bot.tickRate || 20))
  return { timeOfDay: bot.time?.timeOfDay, dimension: bot.game?.dimension, moonPhase: bot.time?.moonPhase, msPerTick: Number.isFinite(msPerTick) ? msPerTick : null }
}

// The bot's own hand, for the first-person view: what it holds, its skin, the light at its eyes. A swing is
// seen in the arm_animation packets the bot sends (bot.swingArm, attacks and digging all send one).
function selfPacket (bot) {
  const e = bot.entity
  return { held: bot.heldItem ? bot.heldItem.name : null, light: e ? lightAt(bot, e) : undefined, ...(e ? playerSkin(bot, e) : {}) }
}

function hookSwings (bot) {
  if (bot.__viewerSwingHook) return
  bot.__viewerSwingHook = true
  const write = bot._client.write.bind(bot._client)
  bot._client.write = (name, params) => {
    if (name === 'arm_animation') bot.emit('viewerSwing', params && params.hand)
    return write(name, params)
  }
}

// the names of what an entity holds and wears: [main hand, offhand, boots, leggings, chestplate, helmet]
function equipmentNames (e) {
  if (!e.equipment) return undefined
  const names = []
  for (let i = 0; i < 6; i++) names.push(e.equipment[i] ? e.equipment[i].name : null)
  return names
}

// what a viewer needs to draw an entity it has not seen before
function spawnPacket (bot, e) {
  return { kind: e.type, equipment: equipmentNames(e), light: lightAt(bot, e), id: e.id, name: e.name, pos: e.position, width: e.width, height: e.height, username: e.username, riding: !!e.vehicle, itemName: droppedItemName(bot.registry, e), ...playerSkin(bot, e) }
}

class WorldView extends EventEmitter {
  constructor (world, viewDistance, position = new Vec3(0, 0, 0), emitter = null) {
    super()
    this.world = world
    this.viewDistance = viewDistance
    this.loadedChunks = {}
    // loadChunk awaits the world, so a load can finish after its column was unloaded or the world
    // was replaced. Each load records a token under its column key and the world generation it read
    // from; it only emits if both are still current once the column arrives.
    this.pendingLoads = {}
    this.nextLoadToken = 0
    this.worldGeneration = 0
    this.lastPos = new Vec3(0, 0, 0).update(position)
    this.emitter = emitter || this

    this.listeners = {}
    this.emitter.on('mouseClick', async (click) => {
      const ori = new Vec3(click.origin.x, click.origin.y, click.origin.z)
      const dir = new Vec3(click.direction.x, click.direction.y, click.direction.z)
      const block = this.world.raycast(ori, dir, 256)
      if (!block) return
      this.emit('blockClicked', block, block.face, click.button)
    })
  }

  listenToBot (bot) {
    const worldView = this
    this.listeners[bot.username] = {
      // 'move': botPosition,
      entitySpawn: function (e) {
        if (e === bot.entity) return
        worldView.emitter.emit('entity', spawnPacket(bot, e))
      },
      entityUpdate: function (e) {
        const itemName = droppedItemName(bot.registry, e)
        if (itemName !== undefined) worldView.emitter.emit('entity', { id: e.id, pos: e.position, itemName })
      },
      entityMoved: function (e) {
        worldView.emitter.emit('entity', { id: e.id, pos: e.position, pitch: e.pitch, yaw: e.yaw, light: lightAt(bot, e) })
      },
      entityAttach: function (e) {
        worldView.emitter.emit('entity', { id: e.id, riding: true })
      },
      entityDetach: function (e) {
        worldView.emitter.emit('entity', { id: e.id, riding: false })
      },
      entityHurt: function (e) {
        if (e === bot.entity) worldView.emitter.emit('self', { hurt: true }) // the camera's hurt tilt
        else worldView.emitter.emit('entity', { id: e.id, hurt: true })
      },
      // a swing of the main hand: the animate packet (mineflayer's entitySwingArm) or 26.x's swing_animation
      entitySwingArm: function (e) {
        if (e !== bot.entity) worldView.emitter.emit('entity', { id: e.id, swing: true })
      },
      entityEquip: function (e) {
        if (e !== bot.entity) worldView.emitter.emit('entity', { id: e.id, equipment: equipmentNames(e) })
      },
      blockBreakProgressObserved: function (block, stage) {
        worldView.emitter.emit('blockBreak', { pos: block.position, stage })
      },
      blockBreakProgressEnd: function (block) {
        worldView.emitter.emit('blockBreak', { pos: block.position, stage: -1 })
      },
      // the bot's own digging, which the server does not send back to it: the stage from the dig time
      physicsTick: function () {
        const target = bot.targetDigBlock
        const dig = worldView.digging
        if (target && (!dig || !dig.pos.equals(target.position))) {
          let total = 0
          try { total = bot.digTime(target) } catch {}
          worldView.digging = { pos: target.position.clone(), start: performance.now(), total, stage: -1 }
        } else if (!target && dig) {
          worldView.emitter.emit('blockBreak', { pos: dig.pos, stage: -1 })
          worldView.digging = null
          return
        }
        const d = worldView.digging
        if (!d || !(d.total > 0)) return
        const stage = Math.min(9, Math.floor((performance.now() - d.start) / d.total * 10))
        if (stage !== d.stage) {
          d.stage = stage
          worldView.emitter.emit('blockBreak', { pos: d.pos, stage })
        }
      },
      entityDead: function (e) {
        worldView.emitter.emit('entity', { id: e.id, dead: true })
      },
      entityGone: function (e) {
        worldView.emitter.emit('entity', { id: e.id, delete: true })
      },
      chunkColumnLoad: function (pos) {
        worldView.loadChunk(pos)
      },
      chunkColumnUnload: function (pos) {
        worldView.unloadChunk(pos)
      },
      // A dimension change or server transfer unloads every column (each arrives above as a
      // chunkColumnUnload) and may replace bot.world with a fresh object; follow it so chunks that
      // load afterwards are read from the world the bot is now in, not the one it left.
      login: function () {
        worldView.setWorld(bot.world)
      },
      time: function () {
        worldView.emitter.emit('time', timePacket(bot))
      },
      heldItemChanged: function () {
        worldView.emitter.emit('self', { held: bot.heldItem ? bot.heldItem.name : null })
      },
      viewerSwing: function (hand) {
        // the main hand (0, or 'main_hand' as 26.x names it); the offhand is not drawn
        if (!hand || hand === 'main_hand') worldView.emitter.emit('self', { swing: true })
      },
      move: function () {
        const light = bot.entity && lightAt(bot, bot.entity)
        if (light && String(light) !== String(worldView.selfLight)) {
          worldView.selfLight = light
          worldView.emitter.emit('self', { light })
        }
      },
      tickRate: function () {
        worldView.emitter.emit('time', timePacket(bot))
      },
      blockUpdate: function (oldBlock, newBlock) {
        const stateId = newBlock.stateId ? newBlock.stateId : ((newBlock.type << 4) | newBlock.metadata)
        worldView.emitter.emit('blockUpdate', { pos: oldBlock.position, stateId })
      }
    }

    for (const [evt, listener] of Object.entries(this.listeners[bot.username])) {
      bot.on(evt, listener)
    }
    this.swingPacket = (packet) => {
      if (packet.hand !== 0 || packet.entityId === bot.entity?.id) return
      this.emitter.emit('entity', { id: packet.entityId, swing: true, swingTicks: packet.duration > 0 ? packet.duration : undefined })
    }
    bot._client.on('swing_animation', this.swingPacket)
    this.emitter.emit('time', timePacket(bot))
    hookSwings(bot)
    this.emitter.emit('self', selfPacket(bot))

    for (const id in bot.entities) {
      const e = bot.entities[id]
      if (e && e !== bot.entity) {
        this.emitter.emit('entity', spawnPacket(bot, e))
      }
    }
  }

  // Everything a viewer joining a view that is already running needs, sent to that viewer alone (emitter):
  // the version, the chunks this view has loaded, read fresh from the world so later block changes are in
  // them, and the bot's entities as they are now (dropped items with their stack, players with their skin).
  // Lets one WorldView serve many viewers, each joining whenever it likes.
  async sendSnapshot (bot, emitter) {
    emitter.emit('version', bot.version)
    emitter.emit('time', timePacket(bot))
    emitter.emit('self', selfPacket(bot))
    for (const key of Object.keys(this.loadedChunks)) {
      const [x, z] = key.split(',').map(Number)
      const column = await this.world.getColumnAt(new Vec3(x, 0, z))
      if (column) emitter.emit('loadChunk', { x, z, chunk: column.toJson() })
    }
    for (const e of Object.values(bot.entities)) {
      if (e && e !== bot.entity) emitter.emit('entity', spawnPacket(bot, e))
    }
  }

  removeListenersFromBot (bot) {
    if (this.swingPacket) bot._client.removeListener('swing_animation', this.swingPacket)
    for (const [evt, listener] of Object.entries(this.listeners[bot.username])) {
      bot.removeListener(evt, listener)
    }
    delete this.listeners[bot.username]
  }

  async init (pos) {
    const [botX, botZ] = chunkPos(pos)

    const positions = []
    spiral(this.viewDistance * 2, this.viewDistance * 2, (x, z) => {
      const p = new Vec3((botX + x) * 16, 0, (botZ + z) * 16)
      positions.push(p)
    })

    this.lastPos.update(pos)
    await this._loadChunks(positions)
  }

  async _loadChunks (positions, sliceSize = 5, waitTime = 0) {
    for (let i = 0; i < positions.length; i += sliceSize) {
      await new Promise((resolve) => setTimeout(resolve, waitTime))
      await Promise.all(positions.slice(i, i + sliceSize).map(p => this.loadChunk(p)))
    }
  }

  setWorld (world) {
    this.world = world
    this.worldGeneration++
  }

  async loadChunk (pos) {
    const [botX, botZ] = chunkPos(this.lastPos)
    const dx = Math.abs(botX - Math.floor(pos.x / 16))
    const dz = Math.abs(botZ - Math.floor(pos.z / 16))
    if (dx < this.viewDistance && dz < this.viewDistance) {
      const key = `${pos.x},${pos.z}`
      const token = ++this.nextLoadToken
      const generation = this.worldGeneration
      this.pendingLoads[key] = token
      const column = await this.world.getColumnAt(pos)
      if (this.pendingLoads[key] !== token || this.worldGeneration !== generation) return
      delete this.pendingLoads[key]
      if (column) {
        const chunk = column.toJson()
        this.emitter.emit('loadChunk', { x: pos.x, z: pos.z, chunk })
        this.loadedChunks[key] = true
      }
    }
  }

  unloadChunk (pos) {
    this.emitter.emit('unloadChunk', { x: pos.x, z: pos.z })
    delete this.loadedChunks[`${pos.x},${pos.z}`]
    delete this.pendingLoads[`${pos.x},${pos.z}`]
  }

  async updatePosition (pos, force = false) {
    const [lastX, lastZ] = chunkPos(this.lastPos)
    const [botX, botZ] = chunkPos(pos)
    if (lastX !== botX || lastZ !== botZ || force) {
      const newView = new ViewRect(botX, botZ, this.viewDistance)
      for (const coords of Object.keys(this.loadedChunks)) {
        const x = parseInt(coords.split(',')[0])
        const z = parseInt(coords.split(',')[1])
        const p = new Vec3(x, 0, z)
        if (!newView.contains(Math.floor(x / 16), Math.floor(z / 16))) {
          this.unloadChunk(p)
        }
      }
      const positions = []
      spiral(this.viewDistance * 2, this.viewDistance * 2, (x, z) => {
        const p = new Vec3((botX + x) * 16, 0, (botZ + z) * 16)
        if (!this.loadedChunks[`${p.x},${p.z}`]) {
          positions.push(p)
        }
      })
      this.lastPos.update(pos)
      await this._loadChunks(positions)
    } else {
      this.lastPos.update(pos)
    }
  }
}

module.exports = { WorldView, lightAt, timePacket }
