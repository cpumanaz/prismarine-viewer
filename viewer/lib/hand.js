// The first-person hand: the bot's right arm in its skin when the hand is empty, the held item otherwise,
// placed and swung by vanilla's ItemInHandRenderer transforms (renderPlayerArm, applyItemArmTransform,
// applyItemArmAttackTransform and the item models' firstperson_righthand display). It is drawn in its own
// scene over the world, after a depth clear, as the game draws it. Times are in game ticks.
const THREE = require('three')
const { loadTexture } = globalThis.isElectron ? require('./utils.electron.js') : require('./utils')
const { getItemMesh } = require('./entity/Item')
const { brightness } = require('./sky')

const SWING_TICKS = 6 // LivingEntity.getCurrentSwingDuration without haste or mining fatigue
const EQUIP_TICKS = 4 // the hand dips and comes back up when the held item changes
const deg = Math.PI / 180

// a cuboid in model pixels (y down, as vanilla's ModelPart cubes) with a 64x64 skin's box UV layout at (u, v)
function skinBox (x0, y0, z0, w, h, d, u, v) {
  const g = new THREE.BoxGeometry(w, h, d)
  g.translate(x0 + w / 2, y0 + h / 2, z0 + d / 2)
  // BoxGeometry puts a face's texture top at +y; model y points down, so the texture's top row (the shoulder,
  // for an arm) belongs at -y: flip each face vertically
  const rect = (px, py, pw, ph) => {
    const u0 = px / 64; const u1 = (px + pw) / 64; const v0 = 1 - py / 64; const v1 = 1 - (py + ph) / 64
    return [u0, v1, u1, v1, u0, v0, u1, v0]
  }
  // BoxGeometry faces: +x, -x, +y, -y, +z, -z. Model y points down, so +y is the bottom of the arm.
  const faces = [
    rect(u + d + w, v + d, d, h), // +x
    rect(u, v + d, d, h), // -x
    rect(u + d + w, v, w, d), // +y: bottom
    rect(u + d, v, w, d), // -y: top
    rect(u + 2 * d + w, v + d, w, h), // +z: back
    rect(u + d, v + d, w, h) // -z: front
  ]
  g.setAttribute('uv', new THREE.Float32BufferAttribute(faces.flat(), 2))
  return g
}

class Hand {
  constructor () {
    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.01, 10)
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.75))
    const sun = new THREE.DirectionalLight(0xffffff, 0.4)
    sun.position.set(0.2, 1, 0.6)
    this.scene.add(sun)
    this.armMaterial = new THREE.MeshLambertMaterial({ transparent: true, alphaTest: 0.1 })
    this.arm = null
    this.armRoot = new THREE.Group()
    this.itemRoot = new THREE.Group()
    this.scene.add(this.armRoot, this.itemRoot)
    this.version = null
    this.itemName = null
    this.item = null
    this.swingTicks = null // ticks since the swing started, or null
    this.equipTicks = EQUIP_TICKS
    this.light = [0, 15]
    this.visible = false
    this.setSkin(null, 'wide')
  }

  setVersion (version) {
    this.version = version
    if (this.skin) this.setSkin(this.skin.url, this.skin.model) // the default skin is in the version's textures
    const name = this.itemName
    this.itemName = undefined
    this.setItem(name)
  }

  // skin: a texture URL (null: the default skin for the model); model: 'wide' (Steve) or 'slim' (Alex)
  setSkin (skin, model = 'wide') {
    this.skin = { url: skin, model }
    const slim = model === 'slim'
    if (this.arm) { this.armRoot.remove(this.arm); this.arm.geometry.dispose() }
    // PlayerModel's right arm: pivot (-5, 2, 0), or (-5, 2.5, 0) and 3 px wide for the slim model
    this.arm = new THREE.Mesh(skinBox(slim ? -2 : -3, -2, -2, slim ? 3 : 4, 12, 4, 40, 16), this.armMaterial)
    this.arm.position.set(-5, slim ? 2.5 : 2, 0)
    this.armRoot.add(this.arm)
    const apply = texture => {
      texture.magFilter = THREE.NearestFilter
      texture.minFilter = THREE.NearestFilter
      this.armMaterial.map = texture
      this.armMaterial.needsUpdate = true
    }
    // the default skins: entity/player/{wide,slim}/ since 1.20.2, entity/{steve,alex} before
    const name = slim ? 'alex' : 'steve'
    const older = `textures/1.16.4/entity/${name}.png`
    if (skin) return loadTexture(skin, apply, () => loadTexture(older, apply))
    if (!this.version) return
    loadTexture(`textures/${this.version}/entity/player/${slim ? 'slim' : 'wide'}/${name}.png`, apply, () => loadTexture(older, apply))
  }

  setItem (name) {
    name = name || null
    if (name === this.itemName) return
    this.itemName = name
    this.equipTicks = 0
    if (this.item) { this.itemRoot.remove(this.item); if (this.item.dispose) this.item.dispose() }
    this.item = null
    if (name && this.version) {
      this.item = getItemMesh(name, this.version, () => new THREE.Object3D())
      this.itemRoot.add(this.item)
    }
  }

  swing () { this.swingTicks = 0 }

  setLight (light) { if (light) this.light = light }

  // advance by `ticks` game ticks and pose the arm or the item
  update (ticks, aspect, sky) {
    this.camera.aspect = aspect
    this.camera.updateProjectionMatrix()
    if (this.swingTicks !== null) {
      this.swingTicks += ticks
      if (this.swingTicks >= SWING_TICKS) this.swingTicks = null
    }
    this.equipTicks = Math.min(EQUIP_TICKS, this.equipTicks + ticks)
    const p = this.swingTicks === null ? 0 : this.swingTicks / SWING_TICKS
    // the hand dips out and back in when the item changes (vanilla's equip progress, simplified)
    const equip = Math.sin(Math.PI * this.equipTicks / EQUIP_TICKS) * (this.equipTicks < EQUIP_TICKS ? 0.6 : 0)

    const holding = this.item !== null
    this.armRoot.visible = !holding
    this.itemRoot.visible = holding
    const m = new THREE.Matrix4()
    const T = (x, y, z) => m.multiply(new THREE.Matrix4().makeTranslation(x, y, z))
    const R = (axis, a) => m.multiply(new THREE.Matrix4()[`makeRotation${axis}`](a))
    const S = (s) => m.multiply(new THREE.Matrix4().makeScale(s, s, s))
    const sq = Math.sqrt(p)
    if (!holding) {
      // ItemInHandRenderer.renderPlayerArm, right arm
      T(-0.3 * Math.sin(sq * Math.PI) + 0.64, 0.4 * Math.sin(sq * Math.PI * 2) - 0.6 - equip, -0.4 * Math.sin(p * Math.PI) - 0.72)
      R('Y', 45 * deg)
      R('Y', Math.sin(sq * Math.PI) * 70 * deg)
      R('Z', Math.sin(p * p * Math.PI) * -20 * deg)
      T(-1, 3.6, 3.5)
      R('Z', 120 * deg)
      R('X', 200 * deg)
      R('Y', -135 * deg)
      T(5.6, 0, 0)
      S(1 / 16)
      this.armRoot.matrixAutoUpdate = false
      this.armRoot.matrix.copy(m)
    } else {
      // renderArmWithItem: the swing's sway, applyItemArmTransform, applyItemArmAttackTransform
      T(-0.4 * Math.sin(sq * Math.PI), 0.2 * Math.sin(sq * Math.PI * 2), -0.2 * Math.sin(p * Math.PI))
      T(0.56, -0.52 - equip, -0.72)
      R('Y', (45 + Math.sin(p * p * Math.PI) * -20) * deg)
      R('Z', Math.sin(sq * Math.PI) * -20 * deg)
      R('X', Math.sin(sq * Math.PI) * -80 * deg)
      R('Y', -45 * deg)
      // the model's firstperson_righthand display: item/generated or block/block. Item.js builds a sprite
      // 0.5 wide and a block 0.25 wide, so scale them back to a block before the display scale.
      const size = this.item.item ? this.item.item.size : 0
      if (size === 0.25) {
        R('Y', 45 * deg)
        S(0.4 / 0.25)
      } else {
        T(1.13 / 16, 3.2 / 16, 1.13 / 16)
        R('Y', -90 * deg)
        R('Z', 25 * deg)
        S(0.68 / 0.5)
      }
      this.itemRoot.matrixAutoUpdate = false
      this.itemRoot.matrix.copy(m)
      // Item.js lifts its pivot for the ground bob: the hand holds it by its middle
      if (this.item.item) this.item.item.pivot.position.set(0, 0, 0)
    }
    const v = brightness(this.light[0], this.light[1], sky)
    this.scene.traverse(o => { if (o.material && o.material.color) o.material.color.setRGB(v, v, v) })
  }

  render (renderer) {
    if (!this.visible) return
    const autoClear = renderer.autoClear
    renderer.autoClear = false // keep the world drawn underneath
    renderer.clearDepth()
    renderer.render(this.scene, this.camera)
    renderer.autoClear = autoClear
  }
}

module.exports = { Hand, SWING_TICKS }
