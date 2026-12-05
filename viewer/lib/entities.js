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
      const poser = makePoser(e.mesh)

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
        for (const limb of Object.values(limbs)) limb.rotation.order = 'ZYX' // as ModelPart turns: z, then y, then x
      }
      e.mesh.pose = { name: 'standing', water: false, pitch: 0, bedYaw: null, swim: 0, fly: 0, spin: 0, tread: 0, poser, ...humanoidBones(e.mesh) }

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

// The model's parts go in one group (the poser) under the entity's mesh, so a pose can turn the whole body about the
// feet (swimming, flying, sleeping) under the mesh's own yaw, and leave the name above it upright.
function makePoser (mesh) {
  const poser = new THREE.Object3D()
  poser.name = 'poser'
  for (const child of [...mesh.children]) poser.add(child)
  mesh.add(poser)
  return poser
}

// A humanoid's head, body, arms and legs, as vanilla's HumanoidModel has them: each its own part, none hung from the
// body (the geometry hangs them from it). Moved off the body where they hang from it, at the same place, so the body
// can lean (crouching) without tipping the head and limbs with it. Their rest positions are kept for the pose.
function humanoidBones (mesh) {
  const find = (name) => { let found = null; mesh.traverse(o => { if (!found && o.isBone && o.name.toLowerCase() === name.toLowerCase()) found = o }); return found }
  const parts = { body: find('body'), head: find('head'), leftArm: find('leftArm'), rightArm: find('rightArm'), leftLeg: find('leftLeg'), rightLeg: find('rightLeg') }
  if (!Object.values(parts).every(Boolean)) return {} // not a humanoid: only the whole body is posed
  const { body } = parts
  const unturned = Object.values(parts).every(o => o.rotation.x === 0 && o.rotation.y === 0 && o.rotation.z === 0)
  if (!unturned) return {}
  if (body.parent) {
    for (const part of Object.values(parts)) {
      if (part && part !== body && part.parent === body) {
        part.position.add(body.position)
        body.parent.add(part)
      }
    }
  }
  const rest = {}
  for (const [name, part] of Object.entries(parts)) rest[name] = part.position.clone()
  return { bones: parts, rest }
}

const wrapRad = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const lerp = (t, a, b) => a + (b - a) * t
const rotlerp = (t, a, b) => a + wrapRad(b - a) * t
const approach = (v, target, step) => v < target ? Math.min(target, v + step) : Math.max(target, v - step)
const quadraticArm = (f) => -65 * f + f * f // HumanoidModel.quadraticArmUpdate

// The pose (the entity's 'pose' metadata, from the server), as vanilla's HumanoidModel.setupAnim and
// LivingEntityRenderer.setupRotations draw it, after the walk has set the limbs:
//   swimming - the body turned flat about the feet (head down the way it looks while in water), the arms in the crawl's
//              stroke (limbSwing % 26), the legs kicking, the head raised to look ahead; eased in and out (swimAmount)
//   crouching - the body leant forward and lowered, the arms forward, the legs back, the whole a little lower
//   sleeping - flat on its back, head on the pillow and feet down the bed (bedYaw)
//   fall_flying / spin_attack - flat along the way it looks (a spin attack spinning about that line)
//   in water, not swimming - treading water: slow alternate kicks and the arms paddling out at the sides
// Model rotations are y-down in vanilla: x and z angles are negated here (y kept), as in animateWalk.
function animatePose (mesh, ticks) {
  const p = mesh.pose
  const w = mesh.walk
  const name = p.name
  p.swim = approach(p.swim, name === 'swimming' ? 1 : 0, 0.09 * ticks) // Player.updateSwimAmount
  p.fly = approach(p.fly, name === 'fall_flying' ? 1 : 0, 0.1 * ticks)
  p.spin = name === 'spin_attack' ? p.spin + ticks : 0
  const down = -p.pitch // vanilla's xRot, in radians: positive looking down
  const poser = p.poser

  // the whole body
  poser.rotation.set(0, 0, 0, 'XYZ')
  poser.position.set(0, 0, 0)
  if (name === 'sleeping') {
    if (p.bedYaw !== null && p.bedYaw !== undefined) mesh.rotation.y = p.bedYaw
    poser.rotation.x = Math.PI / 2 // on its back, the head towards the pillow (behind the feet)
    poser.position.set(0, 0, -(1.62 - 0.1)) // the feet down the bed: the head where the sleeper is (its eye height, less 0.1)
  } else if (name === 'spin_attack') {
    poser.rotation.set(-Math.PI / 2 - down, p.spin * -75 * Math.PI / 180, 0, 'XYZ')
  } else if (p.fly > 0) {
    poser.rotation.x = p.fly * p.fly * (-Math.PI / 2 - down)
  } else if (p.swim > 0) {
    const angle = p.swim * (p.water ? -Math.PI / 2 - down : -Math.PI / 2)
    poser.rotation.x = angle
    // translate(0, -1, 0.3) in the turned frame: the swimmer's middle where its 0.6-high box is
    poser.position.set(0, -1 * Math.cos(angle) - 0.3 * Math.sin(angle), -1 * Math.sin(angle) + 0.3 * Math.cos(angle)).multiplyScalar(p.swim)
  } else if (name === 'crouching' && p.bones) {
    poser.position.y = -0.125
  }

  if (!p.bones) return
  const { head, body, leftArm, rightArm, leftLeg, rightLeg } = p.bones
  const rest = p.rest
  for (const k of Object.keys(rest)) p.bones[k].position.copy(rest[k])
  head.rotation.set(0, 0, 0)
  body.rotation.set(0, 0, 0)
  if (!w) return

  // the limbs as vanilla has them (y-down), from what the walk set
  const java = (o) => ({ x: -o.rotation.x, y: o.rotation.y, z: -o.rotation.z })
  const la = java(leftArm); const ra = java(rightArm); const ll = java(leftLeg); const rl = java(rightLeg)
  let headX = 0

  if (name === 'sleeping') {
    la.x = ra.x = ll.x = rl.x = 0
    la.y = ra.y = ll.y = rl.y = 0
    la.z = ra.z = ll.z = rl.z = 0
  }
  if (name === 'crouching') {
    body.rotation.x = -0.5
    body.position.y -= 3.2
    head.position.y -= 4.2
    leftArm.position.y -= 3.2
    rightArm.position.y -= 3.2
    la.x += 0.4
    ra.x += 0.4
    leftLeg.position.z += 4
    rightLeg.position.z += 4
  }
  if (p.water && p.swim < 1 && name !== 'sleeping' && !w.riding) {
    // treading water: a slow kick and paddle, whether it moves or not
    const t = 1 - p.swim
    p.tread += ticks * 0.18
    ll.x += Math.sin(p.tread) * 0.35 * t
    rl.x -= Math.sin(p.tread) * 0.35 * t
    la.z += (0.35 + Math.sin(p.tread * 2) * 0.15) * t
    ra.z -= (0.35 + Math.sin(p.tread * 2) * 0.15) * t
  }
  if (p.swim > 0) {
    const s = p.swim
    const f = w.pos % 26
    const armR = mesh.swing ? 0 : s // the stroke stops for a swing of the right arm
    let tx, ty, tlz, trz
    if (f < 14) {
      tx = 0; ty = Math.PI
      tlz = Math.PI + 1.8707964 * quadraticArm(f) / quadraticArm(14)
      trz = Math.PI - 1.8707964 * quadraticArm(f) / quadraticArm(14)
    } else if (f < 22) {
      const g = (f - 14) / 8
      tx = Math.PI / 2 * g; ty = Math.PI
      tlz = 5.012389 - 1.8707964 * g
      trz = 1.2707963 + 1.8707964 * g
    } else {
      const g = (f - 22) / 4
      tx = Math.PI / 2 - Math.PI / 2 * g; ty = Math.PI
      tlz = Math.PI; trz = Math.PI
    }
    la.x = rotlerp(s, la.x, tx); la.y = rotlerp(s, la.y, ty); la.z = rotlerp(s, la.z, tlz)
    ra.x = lerp(armR, ra.x, tx); ra.y = lerp(armR, ra.y, ty); ra.z = lerp(armR, ra.z, trz)
    ll.x = lerp(s, ll.x, 0.3 * Math.cos(w.pos * 0.33333334 + Math.PI))
    rl.x = lerp(s, rl.x, 0.3 * Math.cos(w.pos * 0.33333334))
    headX = rotlerp(s, headX, -Math.PI / 4)
  }
  if (p.fly > 0 || name === 'spin_attack') {
    ll.x = rl.x = 0
    la.x = ra.x = 0
  }
  head.rotation.x = -headX
  for (const [o, r] of [[leftArm, la], [rightArm, ra], [leftLeg, ll], [rightLeg, rl]]) o.rotation.set(-r.x, r.y, -r.z, 'ZYX')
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
    // a swimmer's limbs follow its whole movement, up and down too
    const dy = mesh.pose && mesh.pose.swim > 0 ? mesh.position.y - lastPos.y : 0
    const moved = Math.hypot(mesh.position.x - lastPos.x, dy, mesh.position.z - lastPos.z)
    const target = Math.min(1, moved / ticks * 4)
    w.speed += (target - w.speed) * (1 - Math.pow(0.6, ticks))
    w.pos += w.speed * ticks
  }

  const { leftArm, rightArm, leftLeg, rightLeg } = w.limbs
  const { speed, pos } = w
  const t = pos * 0.6662
  leftArm.rotation.set(-Math.cos(t) * speed, 0, 0, 'ZYX')
  rightArm.rotation.set(-Math.cos(t + Math.PI) * speed, 0, 0, 'ZYX')
  leftLeg.rotation.set(-Math.cos(t + Math.PI) * 1.4 * speed, -0.005, 0.005, 'ZYX')
  rightLeg.rotation.set(-Math.cos(t) * 1.4 * speed, 0.005, -0.005, 'ZYX')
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
      if (mesh.pose) animatePose(mesh, ticks)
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
    if (e.pose) {
      if (typeof entity.pose === 'string') e.pose.name = entity.pose
      if (entity.water !== undefined) e.pose.water = !!entity.water
      if (typeof entity.pitch === 'number') e.pose.pitch = entity.pitch
      if (entity.bedYaw !== undefined) e.pose.bedYaw = entity.bedYaw
    }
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
