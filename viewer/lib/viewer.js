const THREE = require('three')
const TWEEN = require('@tweenjs/tween.js')
const { WorldRenderer } = require('./worldrenderer')
const { Entities } = require('./entities')
const { Primitives } = require('./primitives')
const { Sky } = require('./sky')
const { Hand } = require('./hand')
const { Cracks } = require('./cracks')
const { getVersion } = require('./version')
const { Vec3 } = require('vec3')

class Viewer {
  constructor (renderer) {
    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color('lightblue')
    // fade into the sky before the edge of the loaded chunks: a horizon, not a cliff (its colour follows the sky)
    this.scene.fog = new THREE.Fog('lightblue', 40, 88)
    this.sky = new Sky(this.scene)
    this.hand = new Hand()
    this.cracks = new Cracks(this.scene)

    this.ambientLight = new THREE.AmbientLight(0xcccccc)
    this.scene.add(this.ambientLight)

    this.directionalLight = new THREE.DirectionalLight(0xffffff, 0.5)
    this.directionalLight.position.set(1, 1, 0.5).normalize()
    this.directionalLight.castShadow = true
    this.scene.add(this.directionalLight)

    const size = renderer.getSize(new THREE.Vector2())
    this.camera = new THREE.PerspectiveCamera(75, size.x / size.y, 0.1, 1000)

    this.world = new WorldRenderer(this.scene)
    this.entities = new Entities(this.scene)
    this.primitives = new Primitives(this.scene, this.camera)

    this.domElement = renderer.domElement
    this.playerHeight = 1.6
    this.isSneaking = false

    // First-person camera. Poses arrive once per game tick (20 Hz), the screen refreshes at 60 Hz or more, so
    // each new pose starts a glide from where the camera is now to the new pose, lasting the measured
    // interval between poses: the camera keeps moving between ticks, one tick behind the bot.
    this.firstPersonMotion = null // { from, to, start, duration }
    this.poseInterval = 50 // ms, moving average of the time between poses
    this.lastPoseAt = null
    this.setTickMs(50)
  }

  resetAll () {
    this.world.resetWorld()
    this.entities.clear()
    this.primitives.clear()
  }

  setVersion (version) {
    const assetsVersion = getVersion(version)
    if (assetsVersion === null) {
      const msg = `${version} is not supported`
      window.alert(msg)
      console.log(msg)
      return false
    }
    console.log(`Using version: ${version} (assets: ${assetsVersion})`)
    this.version = version
    this.assetsVersion = assetsVersion
    this.world.setVersion(version, assetsVersion)
    this.sky.setAssetsVersion(assetsVersion)
    this.hand.setVersion(assetsVersion)
    this.cracks.setVersion(assetsVersion)
    this.entities.setVersion(assetsVersion)
    this.primitives.clear()
    return true
  }

  addColumn (x, z, chunk) {
    this.world.addColumn(x, z, chunk)
  }

  removeColumn (x, z) {
    this.world.removeColumn(x, z)
  }

  setBlockStateId (pos, stateId) {
    this.world.setBlockStateId(pos, stateId)
  }

  // light sections that changed in a loaded column (worldView's lightUpdate)
  setColumnLight (x, z, sections) {
    this.world.setColumnLight(x, z, sections)
  }

  updateEntity (e) {
    this.entities.update(e)
  }

  updatePrimitive (p) {
    this.primitives.update(p)
  }

  setFirstPersonCamera (pos, yaw, pitch) {
    const now = performance.now()
    const current = this.firstPersonMotion ? this.firstPersonPose(now) : null
    const to = {
      x: pos ? pos.x : this.camera.position.x,
      y: pos ? pos.y + this.playerHeight - (this.isSneaking ? 0.3 : 0) : this.camera.position.y,
      z: pos ? pos.z : this.camera.position.z,
      yaw,
      pitch
    }
    if (current) to.yaw = current.yaw + shortestAngle(yaw - current.yaw) // turn the short way round
    const sinceLast = this.lastPoseAt === null ? null : now - this.lastPoseAt
    if (sinceLast !== null && sinceLast < 4 && this.firstPersonMotion) {
      // a second pose in the same burst (look and move of one tick): same glide, newer target
      this.firstPersonMotion.to = to
      return
    }
    if (sinceLast !== null) this.poseInterval += (Math.min(sinceLast, 250) - this.poseInterval) * 0.2
    this.lastPoseAt = now
    const jumped = !current || Math.hypot(to.x - current.x, to.y - current.y, to.z - current.z) > 8 // a teleport: cut, don't glide
    // poses faster than the screen can show (a server at 200+ TPS): no glide, each frame shows the newest pose
    const duration = jumped || this.poseInterval < 12 ? 0 : this.poseInterval
    this.firstPersonMotion = { from: current || to, to, start: now, duration }
    this.applyFirstPersonPose(duration === 0 ? to : this.firstPersonPose(now))
  }

  firstPersonPose (now) {
    const { from, to, start, duration } = this.firstPersonMotion
    const a = duration > 0 ? Math.min(1, (now - start) / duration) : 1
    const lerp = (p, q) => p + (q - p) * a
    return { x: lerp(from.x, to.x), y: lerp(from.y, to.y), z: lerp(from.z, to.z), yaw: lerp(from.yaw, to.yaw), pitch: lerp(from.pitch, to.pitch) }
  }

  applyFirstPersonPose ({ x, y, z, yaw, pitch }) {
    this.camera.position.set(x, y, z)
    // vanilla's bobHurt: the view rolls up to 14 degrees when the bot is hurt, sin(f^4 pi) over the 10 hurt ticks
    const f = this.hurtTicks === undefined ? 0 : 1 - this.hurtTicks / 10
    const roll = -Math.sin(f * f * f * f * Math.PI) * 14 * Math.PI / 180
    this.camera.rotation.set(pitch, yaw, roll, 'YXZ') // yaw, then pitch: 'ZYX' rolls the horizon whenever pitch is not 0
  }

  // the length of a game tick: animations count game ticks, so they speed up with the server (null: frozen)
  setTickMs (ms) {
    this.tickMs = ms === null ? Infinity : Math.max(1, ms)
    this.entities.tickMs = this.tickMs
    this.world.tickMs = this.tickMs
  }

  listen (emitter) {
    emitter.on('entity', (e) => {
      this.updateEntity(e)
    })

    emitter.on('primitive', (p) => {
      this.updatePrimitive(p)
    })

    emitter.on('loadChunk', ({ x, z, chunk }) => {
      this.addColumn(x, z, chunk)
    })

    emitter.on('lightUpdate', ({ x, z, sections }) => {
      this.setColumnLight(x, z, sections)
    })

    emitter.on('unloadChunk', ({ x, z }) => {
      this.removeColumn(x, z)
    })

    // the bot itself: its hand for the first-person view
    emitter.on('self', (s) => {
      if (s.held !== undefined) this.hand.setItem(s.held)
      if (s.skinModel) this.hand.setSkin(s.skin || null, s.skinModel)
      if (s.light) this.hand.setLight(s.light)
      if (s.swing) this.hand.swing()
      if (s.hurt) this.hurtTicks = 0
    })

    emitter.on('blockBreak', ({ pos, stage }) => {
      this.cracks.set(pos, stage)
    })

    emitter.on('time', (t) => {
      this.sky.setTime(t)
      if (t.msPerTick !== undefined) this.setTickMs(t.msPerTick)
    })

    emitter.on('blockUpdate', ({ pos, stateId }) => {
      this.setBlockStateId(new Vec3(pos.x, pos.y, pos.z), stateId)
    })

    this.domElement.addEventListener('pointerdown', (evt) => {
      const raycaster = new THREE.Raycaster()
      const mouse = new THREE.Vector2()
      mouse.x = (evt.clientX / this.domElement.clientWidth) * 2 - 1
      mouse.y = -(evt.clientY / this.domElement.clientHeight) * 2 + 1
      raycaster.setFromCamera(mouse, this.camera)
      const ray = raycaster.ray
      emitter.emit('mouseClick', { origin: ray.origin, direction: ray.direction, button: evt.button })
    })
  }

  update () {
    if (this.firstPersonMotion) this.applyFirstPersonPose(this.firstPersonPose(performance.now()))
    TWEEN.update()
    const sky = this.sky.update(this.camera, this.scene)
    this.world.setSkyLight(sky)
    this.world.update()
    this.entities.animate(sky)
    const now = performance.now()
    const ticks = this.lastFrame === undefined || !Number.isFinite(this.tickMs) ? 0 : (now - this.lastFrame) / this.tickMs
    this.lastFrame = now
    this.hand.visible = this.firstPersonMotion !== null
    this.hand.update(ticks, this.camera.aspect, sky)
    if (this.hurtTicks !== undefined) {
      this.hurtTicks += ticks
      if (this.hurtTicks >= 10) delete this.hurtTicks
      if (this.firstPersonMotion) this.applyFirstPersonPose(this.firstPersonPose(now))
    }
  }

  // what is drawn over the world after it: the first-person hand
  renderOverlay (renderer) {
    this.hand.render(renderer)
  }

  async waitForChunksToRender () {
    await this.world.waitForChunksToRender()
  }
}

// the signed difference between two angles, in (-PI, PI]
function shortestAngle (d) {
  d = (d + Math.PI) % (2 * Math.PI)
  if (d < 0) d += 2 * Math.PI
  return d - Math.PI
}

module.exports = { Viewer }
