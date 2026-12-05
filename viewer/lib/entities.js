const THREE = require('three')
const TWEEN = require('@tweenjs/tween.js')

const Entity = require('./entity/Entity')
const { getItemMesh, animateItem } = require('./entity/Item')
const { dispose3 } = require('./dispose')
const { brightness } = require('./sky')

const HURT_TICKS = 10 // LivingEntity.hurtDuration
const SWING_TICKS = 6 // LivingEntity.getCurrentSwingDuration
const DEATH_TICKS = 20 // LivingEntity.tickDeath: the body is removed after 20 ticks

const { createCanvas } = require('canvas')

// Mobs newer than the model set (entities.json, 1.16-era Bedrock geometry) drawn with a relative's model and
// their own texture, where the shapes match. Anything else alive gets a plain box (missingModel).
const MODEL_ALIASES = {
  glow_squid: ['squid', 'textures/entity/squid/glow_squid'],
  bogged: ['skeleton', 'textures/entity/skeleton/bogged'],
  parched: ['skeleton', 'textures/entity/skeleton/parched'],
  giant: ['zombie', null],
  illusioner: ['evoker', 'textures/entity/illager/illusioner'],
  mannequin: ['player', null],
  trader_llama: ['llama', null],
  spectral_arrow: ['arrow', 'textures/entity/projectiles/arrow_spectral'],
  furnace_minecart: ['minecart', null],
  spawner_minecart: ['minecart', null]
}
for (const wood of ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak', 'poplar']) {
  MODEL_ALIASES[`${wood}_boat`] = ['boat', `textures/entity/boat/${wood}`]
  MODEL_ALIASES[`${wood}_chest_boat`] = ['boat', `textures/entity/chest_boat/${wood}`]
}

function getEntityMesh (entity, scene, version) {
  // A dropped item is its own item's model, and the stack only arrives after the spawn.
  if (entity.itemName) return getItemMesh(entity.itemName, version, () => missingModel(entity))
  if (entity.name === 'item') return null
  if (entity.name) {
    try {
      const textures = {}
      if (entity.skin) textures.default = entity.skin
      if (entity.cape) textures.cape = entity.cape
      let model = entity.name === 'player' && entity.skinModel === 'slim' ? 'player_slim' : entity.name
      let retexture = null
      if (MODEL_ALIASES[model]) [model, retexture] = MODEL_ALIASES[model]
      if (!Entity.has(model)) return missingModel(entity)
      const e = new Entity(version, model, scene, textures, retexture)

      if (entity.username !== undefined) {
        const canvas = createCanvas(500, 100)

        const ctx = canvas.getContext('2d')
        ctx.font = '50pt Arial'
        ctx.fillStyle = '#000000'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'top'

        const txt = entity.username
        ctx.fillText(txt, 100, 0)

        const tex = new THREE.Texture(canvas)
        tex.needsUpdate = true
        const spriteMat = new THREE.SpriteMaterial({ map: tex })
        const sprite = new THREE.Sprite(spriteMat)
        sprite.position.y += entity.height + 0.6

        e.mesh.add(sprite)
      }
      const limbs = {}
      for (const name of ['leftArm', 'rightArm', 'leftLeg', 'rightLeg']) limbs[name] = e.mesh.getObjectByName(name)
      if (Object.values(limbs).every(Boolean)) {
        e.mesh.walk = { limbs, lastPos: null, speed: 0, pos: 0, age: 0, riding: false, zombieArms: zombieArmMobs.has(entity.name) }
      }

      return e.mesh
    } catch (err) {
      console.log(err)
    }
  }

  return missingModel(entity)
}

// HumanoidModel.setupAttackAnimation, roughly: the right arm (after the walk pose) lifts and strikes down
// across the body, with a twist of the torso's worth of yaw, over the swing's duration in ticks
function animateSwing (mesh, ticks) {
  const s = mesh.swing
  s.ticks += ticks
  if (s.ticks >= s.duration) { delete mesh.swing; return }
  const p = s.ticks / s.duration
  const arm = mesh.walk.limbs.rightArm
  const lift = Math.sin(Math.sqrt(p) * Math.PI)
  arm.rotation.x += lift * 1.2 + Math.sin(p * Math.PI) * 0.4
  arm.rotation.y += lift * 0.4
  arm.rotation.z += Math.sin(p * Math.PI) * -0.3
}

// light an entity like the blocks around it: multiply its materials' colour by the brightness at its position
// (block and sky light from the server, the sky state of this frame)
// (traversed each frame: an item's mesh arrives once its texture has loaded)
// and tinted red while hurt: vanilla's overlay is red at 30% for the 10 ticks of hurtTime
function shade (mesh, sky) {
  const [b, s] = mesh.light || [0, 15]
  const v = brightness(b, s, sky)
  const red = mesh.hurtTicks !== undefined ? 0.3 : 0
  const r = v * (1 - red) + red
  const gb = v * (1 - red)
  mesh.traverse(o => { for (const m of [].concat(o.material || [])) if (m.color && !o.isSprite) m.color.setRGB(r, gb, gb) })
}

// A living entity with no model: a plain box of its size, so it is seen where it is (set
// globalThis.viewerShowMissing to colour these magenta when debugging). Other entities with no model
// (markers, displays, clouds) are not drawn.
const LIVING = new Set(['mob', 'animal', 'hostile', 'passive', 'water_creature', 'ambient', 'living', 'player'])
function missingModel (entity) {
  if (!entity.width || !entity.height || (entity.kind !== undefined && !LIVING.has(entity.kind))) return new THREE.Group()
  const geometry = new THREE.BoxGeometry(entity.width, entity.height, entity.width)
  geometry.translate(0, entity.height / 2, 0)
  const material = new THREE.MeshLambertMaterial({ color: globalThis.viewerShowMissing ? 0xff00ff : 0x9c8f7d })
  return new THREE.Mesh(geometry, material)
}

const zombieArmMobs = new Set(['zombie', 'husk', 'drowned', 'zombie_villager', 'zombified_piglin'])

// Vanilla rotations are in a y-down model space; this model is y-up, so x and z angles are negated
function animateWalk (mesh, ticks) {
  const w = mesh.walk
  const lastPos = w.lastPos
  w.lastPos = mesh.position.clone()
  w.age += ticks
  if (!lastPos) return

  if (w.riding) {
    w.speed = 0
    w.pos = 0
  } else {
    const moved = Math.hypot(mesh.position.x - lastPos.x, mesh.position.z - lastPos.z)
    const target = Math.min(1, moved / ticks * 4)
    w.speed += (target - w.speed) * (1 - Math.pow(0.6, ticks))
    w.pos += w.speed * ticks
  }

  const { leftArm, rightArm, leftLeg, rightLeg } = w.limbs
  const { speed, pos } = w
  const t = pos * 0.6662
  leftArm.rotation.set(-Math.cos(t) * speed, 0, 0)
  rightArm.rotation.set(-Math.cos(t + Math.PI) * speed, 0, 0)
  leftLeg.rotation.set(-Math.cos(t + Math.PI) * 1.4 * speed, -0.005, 0.005)
  rightLeg.rotation.set(-Math.cos(t) * 1.4 * speed, 0.005, -0.005)
  if (w.riding) {
    leftArm.rotation.x += Math.PI / 5
    rightArm.rotation.x += Math.PI / 5
    leftLeg.rotation.set(1.4137167, -Math.PI / 10, 0.07853982)
    rightLeg.rotation.set(1.4137167, Math.PI / 10, -0.07853982)
  }

  if (w.zombieArms) {
    const age = w.age
    leftArm.rotation.set(Math.PI / 2.25 + Math.sin(age * 0.067) * 0.05, 0.1, Math.cos(age * 0.09) * 0.05 + 0.05)
    rightArm.rotation.set(Math.PI / 2.25 - Math.sin(age * 0.067) * 0.05, -0.1, -(Math.cos(age * 0.09) * 0.05 + 0.05))
  }
}

class Entities {
  constructor (scene) {
    this.scene = scene
    this.entities = {}
    // What the spawn said about each dropped item, since later partial updates carry only the id
    this.items = {}
    this.lastAnimate = performance.now()
  }

  setVersion (version) {
    this.version = version
    this.clear()
  }

  animate (sky) {
    const now = performance.now()
    const ticks = Number.isFinite(this.tickMs) ? (now - this.lastAnimate) / (this.tickMs || 50) : 0
    this.lastAnimate = now
    if (ticks === 0) return
    for (const mesh of Object.values(this.entities)) {
      if (mesh.walk) animateWalk(mesh, ticks)
      if (mesh.swing) animateSwing(mesh, ticks)
      if (mesh.item) animateItem(mesh, ticks)
      if (mesh.deathTicks !== undefined) {
        // LivingEntityRenderer.setupRotations: the body tips over sideways, sqrt((t - 1) / 20 * 1.6) of 90 degrees
        mesh.deathTicks += ticks
        if (mesh.deathTicks > DEATH_TICKS * 3) mesh.pendingRemoval = true // never removed by the server: stop drawing
        const f = Math.min(1, Math.sqrt(Math.max(0, (mesh.deathTicks - 1) / DEATH_TICKS * 1.6)))
        mesh.rotation.z = f * Math.PI / 2
        if (mesh.pendingRemoval && mesh.deathTicks >= DEATH_TICKS) this.remove(mesh.entityId)
      }
      if (mesh.hurtTicks !== undefined) {
        mesh.hurtTicks += ticks
        if (mesh.hurtTicks >= HURT_TICKS) delete mesh.hurtTicks
      }
      if (sky) shade(mesh, sky)
    }
  }

  // the item in an entity's right hand, on its model's rightItem bone (the hand), as ItemInHandLayer places it
  setHeld (mesh, name) {
    name = name || null
    if (mesh.heldName === name) return
    mesh.heldName = name
    if (mesh.held) { mesh.held.parent.remove(mesh.held); if (mesh.held.item && mesh.held.item.dispose) mesh.held.item.dispose() }
    mesh.held = null
    if (!name || !this.version) return
    let bone = null
    mesh.traverse(o => { if (!bone && o.isBone && o.name.toLowerCase() === 'rightitem') bone = o })
    if (!bone) mesh.traverse(o => { if (!bone && o.isBone && o.name.toLowerCase() === 'rightarm') bone = o })
    if (!bone) return
    const holder = new THREE.Object3D()
    holder.scale.set(-16, 16, 16) // undo the model's (-1/16, 1/16, 1/16): the item is built in blocks
    const item = getItemMesh(name, this.version, () => new THREE.Object3D())
    holder.item = item
    // as ItemInHandLayer and thirdperson_righthand hold it: the sprite edge-on to the body (in the arm's
    // y-z plane), pointing up and forward out of the fist
    const tilt = new THREE.Object3D()
    tilt.rotation.x = (globalThis.viewerHeldTilt ?? 55) * Math.PI / 180
    item.rotation.y = Math.PI / 2
    tilt.position.set(0, -1 / 16, 0)
    tilt.add(item)
    holder.add(tilt)
    bone.add(holder)
    mesh.held = holder
  }

  remove (id) {
    const e = this.entities[id]
    if (!e) return
    this.scene.remove(e)
    dispose3(e)
    delete this.entities[id]
  }

  clear () {
    for (const mesh of Object.values(this.entities)) {
      this.scene.remove(mesh)
      dispose3(mesh)
    }
    this.entities = {}
    this.items = {}
  }

  update (entity) {
    if (entity.name === 'item') this.items[entity.id] = { name: entity.name, width: entity.width, height: entity.height }
    if (this.items[entity.id]) entity = { ...this.items[entity.id], ...entity }
    if (entity.delete) delete this.items[entity.id]

    // A dropped item's stack arrives after its spawn and can change; its mesh is that stack's model.
    const known = this.entities[entity.id]
    if (known && entity.itemName !== undefined && known.itemName !== entity.itemName) {
      this.scene.remove(known)
      dispose3(known)
      delete this.entities[entity.id]
    }
    if (!this.entities[entity.id]) {
      if (!entity.pos) return
      const mesh = getEntityMesh(entity, this.scene, this.version)
      if (!mesh) return
      mesh.itemName = entity.itemName
      this.entities[entity.id] = mesh
      this.scene.add(mesh)
      if (entity.pos) mesh.position.set(entity.pos.x, entity.pos.y, entity.pos.z)
    }

    const e = this.entities[entity.id]

    if (entity.delete) {
      // a dying entity stays until it has tipped over
      if (e.deathTicks !== undefined && e.deathTicks < DEATH_TICKS) {
        e.pendingRemoval = true
        e.entityId = entity.id
        return
      }
      this.remove(entity.id)
      return
    }

    if (entity.light) e.light = entity.light
    if (entity.pos) {
      new TWEEN.Tween(e.position).to({ x: entity.pos.x, y: entity.pos.y, z: entity.pos.z }, 50).start()
    }
    if (e.walk) {
      if (entity.riding !== undefined) e.walk.riding = entity.riding
      if (entity.hurt) e.walk.speed = 1.5
    }
    if (entity.hurt) e.hurtTicks = 0
    if (entity.equipment) this.setHeld(e, entity.equipment[0])
    if (entity.swing && e.walk) e.swing = { ticks: 0, duration: entity.swingTicks || SWING_TICKS }
    if (entity.dead && e.deathTicks === undefined) {
      e.deathTicks = 0
      e.hurtTicks = 0 // vanilla keeps the red overlay on a dying entity
      e.rotation.order = 'YXZ' // tip over around its own forward axis, after its yaw
    }
    if (entity.yaw) {
      const da = (entity.yaw - e.rotation.y) % (Math.PI * 2)
      const dy = 2 * da % (Math.PI * 2) - da
      new TWEEN.Tween(e.rotation).to({ y: e.rotation.y + dy }, 50).start()
    }
  }
}

module.exports = { Entities }
