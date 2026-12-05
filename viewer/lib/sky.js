// The sky by the game's rules: time of day -> celestial angle -> how much sky light is subtracted, the sky and
// fog colours, and where the sun and moon are. Overworld only has a sky; the Nether and the End have no sky
// light at all. Times are in game ticks (24000 a day); the browser advances the clock between the server's
// time updates at the rate it measured between them, so it follows the server's tick rate.
const THREE = require('three')
const { loadTexture } = globalThis.isElectron ? require('./utils.electron.js') : require('./utils')

const DAY = 24000
const PLAINS_SKY = new THREE.Color(0x78a7ff)
const NIGHT_SKY = new THREE.Color(0x01020a)
const MOON_PHASES = ['full_moon', 'waning_gibbous', 'third_quarter', 'waning_crescent', 'new_moon', 'waxing_crescent', 'first_quarter', 'waxing_gibbous']

// vanilla's DimensionType.timeOfDay: noon 0, sunset 0.25, midnight 0.5, eased so days run a little long
function celestialAngle (timeOfDay) {
  const d = ((timeOfDay / DAY - 0.25) % 1 + 1) % 1
  const eased = 1 - (Math.cos(d * Math.PI) + 1) / 2
  return d + (eased - d) / 3
}

// 0..1: 1 in daylight, 0 at night (vanilla's sky brightness factor, cos(2 pi angle) * 2 + 0.5, clamped)
function daylight (angle) {
  return Math.min(1, Math.max(0, Math.cos(angle * 2 * Math.PI) * 2 + 0.5))
}

// what the client shows for a dimension and a time of day
function skyState (timeOfDay, dimension = 'overworld', moonPhase = 0) {
  const dim = String(dimension)
  if (dim.includes('nether')) {
    return { skyLightOn: false, skyDarken: 15, ambient: 0.14, sky: new THREE.Color(0x330808), fog: new THREE.Color(0x330808), angle: 0, showCelestial: false, moonPhase }
  }
  if (dim.includes('end')) {
    return { skyLightOn: false, skyDarken: 15, ambient: 0.06, sky: new THREE.Color(0x0e0a16), fog: new THREE.Color(0x0e0a16), angle: 0, showCelestial: false, moonPhase }
  }
  const angle = celestialAngle(timeOfDay)
  const day = daylight(angle)
  const skyDarken = 11 * (1 - day) // vanilla rounds this to whole levels; continuous here so dusk fades
  const sky = NIGHT_SKY.clone().lerp(PLAINS_SKY, day)
  const fog = new THREE.Color(0.7529 * (day * 0.94 + 0.06), 0.8471 * (day * 0.94 + 0.06), day * 0.91 + 0.09)
  return { skyLightOn: true, skyDarken, ambient: 0.04, sky, fog, angle, showCelestial: true, moonPhase }
}

class Sky {
  constructor (scene) {
    this.scene = scene
    this.clock = null // { tod, at, rate (ticks per ms) }
    this.dimension = 'overworld'
    this.moonPhase = 0
    this.group = new THREE.Group()
    const plane = (size) => new THREE.PlaneGeometry(size, size)
    const material = () => new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })
    this.sun = new THREE.Mesh(plane(60), material())
    this.moon = new THREE.Mesh(plane(40), material())
    for (const body of [this.sun, this.moon]) { body.renderOrder = -1; body.frustumCulled = false; this.group.add(body) }
    scene.add(this.group)
    this.state = skyState(6000)
  }

  setAssetsVersion (version) {
    const nearest = (texture) => { texture.magFilter = THREE.NearestFilter; texture.minFilter = THREE.NearestFilter; return texture }
    loadTexture(`textures/${version}/environment/celestial/sun.png`, t => { this.sun.material.map = nearest(t); this.sun.material.needsUpdate = true })
    this.moonVersion = version
    this.setMoonPhase(this.moonPhase)
  }

  setMoonPhase (phase) {
    this.moonPhase = ((phase % 8) + 8) % 8
    if (!this.moonVersion) return
    loadTexture(`textures/${this.moonVersion}/environment/celestial/moon/${MOON_PHASES[this.moonPhase]}.png`, t => {
      t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter
      this.moon.material.map = t; this.moon.material.needsUpdate = true
    })
  }

  // a time update from the server: { timeOfDay, dimension, moonPhase }
  setTime ({ timeOfDay, dimension, moonPhase }) {
    const now = performance.now()
    if (dimension !== undefined) this.dimension = dimension
    if (moonPhase !== undefined && moonPhase !== this.moonPhase) this.setMoonPhase(moonPhase)
    if (timeOfDay === undefined || timeOfDay === null) return
    let rate = 0
    if (this.clock) {
      const elapsed = now - this.clock.at
      let advanced = timeOfDay - this.clock.tod
      if (advanced < -DAY / 2) advanced += DAY // past midnight
      // only a steady forward clock counts as the day cycle; a jump (/time set) or a stop resets the rate
      if (elapsed > 0 && advanced >= 0 && advanced < 2000) rate = advanced / elapsed
      rate = this.clock.rate ? this.clock.rate + (rate - this.clock.rate) * 0.3 : rate
    }
    this.clock = { tod: timeOfDay, at: now, rate }
  }

  timeOfDay (now = performance.now()) {
    if (!this.clock) return 6000
    return (this.clock.tod + (now - this.clock.at) * this.clock.rate) % DAY
  }

  // once a frame: returns the sky state so the world and entities can apply it
  update (camera, scene) {
    const state = skyState(this.timeOfDay(), this.dimension, this.moonPhase)
    this.state = state
    scene.background = state.sky
    if (scene.fog) scene.fog.color.copy(state.fog)
    this.group.visible = state.showCelestial
    if (state.showCelestial) {
      // the sun rises in the east (+x), is overhead at noon (angle 0) and sets in the west; the moon opposite
      const a = state.angle * 2 * Math.PI
      const dir = new THREE.Vector3(-Math.sin(a), Math.cos(a), 0)
      this.group.position.copy(camera.position)
      this.sun.position.copy(dir).multiplyScalar(300)
      this.moon.position.copy(dir).multiplyScalar(-300)
      this.sun.lookAt(camera.position)
      this.moon.lookAt(camera.position)
    }
    return state
  }
}

// brightness of a point with block light b and sky light s (levels 0..15) under a sky state: the shader's formula
function brightness (b, s, state) {
  const curve = (l) => l / (4 - 3 * l)
  const sky = state.skyLightOn ? Math.max(0, s - state.skyDarken) / 15 : 0
  const level = Math.max(curve(b / 15), curve(sky))
  return state.ambient + (1 - state.ambient) * level
}

module.exports = { Sky, skyState, celestialAngle, brightness }
