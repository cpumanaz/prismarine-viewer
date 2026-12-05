/* global Worker */
const THREE = require('three')
const Vec3 = require('vec3').Vec3
const { loadTexture, loadJSON } = globalThis.isElectron ? require('./utils.electron.js') : require('./utils')
const { EventEmitter } = require('events')
const { dispose3 } = require('./dispose')

function mod (x, n) {
  return ((x % n) + n) % n
}

class WorldRenderer {
  constructor (scene, numWorkers = 4) {
    this.sectionMeshs = {}
    this.active = false
    this.version = undefined
    this.assetsVersion = undefined
    // World Y bounds, fetched per version in setVersion. Defaults match pre-1.18.
    this.minY = 0
    this.worldHeight = 256
    this.boundsReady = Promise.resolve()
    this.boundsGeneration = 0
    this.scene = scene
    this.loadedChunks = {}
    this.sectionsOutstanding = new Set()
    this.renderUpdateEmitter = new EventEmitter()
    this.blockStatesData = undefined
    this.texturesDataUrl = undefined

    this.material = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, alphaTest: 0.1 })
    // Animated textures are packed as vertical runs of frames; each vertex
    // carries (frames, frametime, framestep) and the shader steps down the run
    // in ticks. The step is per-vertex rather than a uniform because tiles keep
    // their native resolution, so frame height varies across the atlas.
    //
    // Light: each vertex carries its block and sky light (0..1, from the mesher). Brightness follows vanilla's
    // lightmap: a level l of 15 gives l' / (4 - 3 l'), sky light is first reduced by skyDarken (0 at noon, up to
    // 11 at midnight; the sky light 15 of a field at night becomes 4), block light is slightly warm, and a floor
    // (ambient) keeps level 0 from pure black. Changing the time only changes uniforms, never the meshes.
    this.uniforms = { time: { value: 0 }, skyDarken: { value: 0 }, skyLightOn: { value: 1 }, ambient: { value: 0.04 } }
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms)
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', 'attribute vec3 animation;\nattribute vec2 light;\nuniform float time;\nuniform float skyDarken;\nuniform float skyLightOn;\nuniform float ambient;\n#include <common>')
        .replace('#include <color_vertex>', `#include <color_vertex>
#ifdef USE_COLOR
{
  float b = light.x;
  float s = skyLightOn * max(0.0, light.y * 15.0 - skyDarken) / 15.0;
  vec3 bc = vec3(1.0, 0.93, 0.82) * (b / (4.0 - 3.0 * b));
  vec3 sc = vec3(s / (4.0 - 3.0 * s));
  vColor.rgb *= ambient + (1.0 - ambient) * max(bc, sc);
}
#endif`)
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_UV\nvUv.y += mod(floor(time / animation.y), animation.x) * animation.z;\n#endif')
    }

    this.workers = []
    this.raycasts = new Map() // id -> resolve, for rays the first worker answers
    this.nextRaycast = 0
    for (let i = 0; i < numWorkers; i++) {
      // Node environement needs an absolute path, but browser needs the url of the file
      let src = __dirname
      if (typeof window !== 'undefined') src = 'worker.js'
      else src += '/worker.js'

      const worker = new Worker(src)
      worker.onmessage = ({ data }) => {
        if (data.type === 'geometry') {
          let mesh = this.sectionMeshs[data.key]
          if (mesh) {
            this.scene.remove(mesh)
            dispose3(mesh)
            delete this.sectionMeshs[data.key]
          }

          const chunkCoords = data.key.split(',')
          if (!this.loadedChunks[chunkCoords[0] + ',' + chunkCoords[2]]) return
          // an empty section: no mesh at all, rather than one more object with nothing to draw
          if (!data.geometry || data.geometry.positions.length === 0) return

          const geometry = new THREE.BufferGeometry()
          geometry.setAttribute('position', new THREE.BufferAttribute(data.geometry.positions, 3))
          geometry.setAttribute('normal', new THREE.BufferAttribute(data.geometry.normals, 3))
          geometry.setAttribute('color', new THREE.BufferAttribute(data.geometry.colors, 3))
          geometry.setAttribute('uv', new THREE.BufferAttribute(data.geometry.uvs, 2))
          geometry.setAttribute('animation', new THREE.BufferAttribute(data.geometry.animations, 3))
          geometry.setAttribute('light', new THREE.BufferAttribute(data.geometry.lights, 2))
          geometry.setIndex(data.geometry.indices)

          mesh = new THREE.Mesh(geometry, this.material)
          mesh.position.set(data.geometry.sx, data.geometry.sy, data.geometry.sz)
          this.sectionMeshs[data.key] = mesh
          this.scene.add(mesh)
        } else if (data.type === 'raycast') {
          const done = this.raycasts.get(data.id)
          this.raycasts.delete(data.id)
          if (done) done(data.distances)
        } else if (data.type === 'sectionFinished') {
          this.sectionsOutstanding.delete(data.key)
          this.renderUpdateEmitter.emit('update')
        }
      }
      if (worker.on) worker.on('message', (data) => { worker.onmessage({ data }) })
      this.workers.push(worker)
    }
  }

  resetWorld () {
    this.active = false
    for (const mesh of Object.values(this.sectionMeshs)) {
      this.scene.remove(mesh)
    }
    this.sectionMeshs = {}
    for (const worker of this.workers) {
      worker.postMessage({ type: 'reset' })
    }
  }

  setVersion (version, assetsVersion = version) {
    this.version = version
    this.assetsVersion = assetsVersion
    // Counter rather than a boundsReady comparison: loadJSON may call back
    // synchronously, before boundsReady is assigned.
    const generation = ++this.boundsGeneration
    this.boundsReady = new Promise(resolve => {
      loadJSON('worldBounds.json', (bounds) => {
        // A later setVersion() owns minY/worldHeight now.
        if (generation !== this.boundsGeneration) return resolve()
        // worldBounds.json only has entries for supportedVersions, while
        // version is the server's exact version, so fall back to the snapped
        // assets version (same major, hence same bounds) when it is absent.
        const { minY = 0, worldHeight = 256 } = bounds[version] ?? bounds[assetsVersion] ?? {}
        this.minY = minY
        this.worldHeight = worldHeight
        resolve()
      })
    })
    this.resetWorld()
    this.active = true
    for (const worker of this.workers) {
      worker.postMessage({ type: 'version', version })
    }

    this.updateTexturesData()
  }

  updateTexturesData () {
    loadTexture(this.texturesDataUrl || `textures/${this.assetsVersion}.png`, texture => {
      texture.magFilter = THREE.NearestFilter
      texture.minFilter = THREE.NearestFilter
      texture.flipY = false
      this.material.map = texture
      this.material.needsUpdate = true
    })

    const loadBlockStates = () => {
      return new Promise(resolve => {
        if (this.blockStatesData) return resolve(this.blockStatesData)
        // as text where the loader allows it: posting the parsed object structured-clones megabytes per worker
        // on the main thread (about 200 ms for 4 workers); a string is copied cheaply and each worker parses it
        return loadJSON(`blocksStates/${this.assetsVersion}.json`, resolve, { raw: true })
      })
    }
    loadBlockStates().then((blockStates) => {
      for (const worker of this.workers) {
        worker.postMessage({ type: 'blockStates', json: blockStates })
      }
    })
  }

  // the sky's effect on block light, from the sky state (sky.js): see the shader above
  setSkyLight ({ skyDarken, skyLightOn, ambient }) {
    this.uniforms.skyDarken.value = skyDarken
    this.uniforms.skyLightOn.value = skyLightOn ? 1 : 0
    this.uniforms.ambient.value = ambient
  }

  // animated textures advance in game ticks
  update () {
    const now = performance.now()
    if (this.lastUpdate !== undefined && Number.isFinite(this.tickMs)) this.uniforms.time.value += (now - this.lastUpdate) / this.tickMs
    this.lastUpdate = now
  }

  addColumn (x, z, chunk) {
    this.loadedChunks[`${x},${z}`] = true
    for (const worker of this.workers) {
      worker.postMessage({ type: 'chunk', x, z, chunk })
    }
    // The worker cannot mesh anything until blockStates lands, so waiting on the
    // bounds fetch here costs no rendering latency.
    this.whenBoundsReady(() => {
      for (let y = this.minY; y < this.minY + this.worldHeight; y += 16) {
        const loc = new Vec3(x, y, z)
        this.setSectionDirty(loc)
        this.setSectionDirty(loc.offset(-16, 0, 0))
        this.setSectionDirty(loc.offset(16, 0, 0))
        this.setSectionDirty(loc.offset(0, 0, -16))
        this.setSectionDirty(loc.offset(0, 0, 16))
      }
    })
  }

  // light that changed in a loaded column: the workers take the new sections, and every section whose faces can
  // look into them (the section, the ones above and below, and the four beside it) is meshed again
  setColumnLight (x, z, sections) {
    if (!this.loadedChunks[`${x},${z}`]) return
    for (const worker of this.workers) {
      worker.postMessage({ type: 'light', x, z, sections })
    }
    this.whenBoundsReady(() => {
      const dirty = new Set()
      for (const { i } of sections) {
        const y = this.minY + (i - 1) * 16
        for (const [dx, dy, dz] of [[0, 0, 0], [0, -16, 0], [0, 16, 0], [-16, 0, 0], [16, 0, 0], [0, 0, -16], [0, 0, 16]]) {
          const sy = y + dy
          if (sy < this.minY || sy >= this.minY + this.worldHeight) continue
          dirty.add(`${x + dx},${sy},${z + dz}`)
        }
      }
      for (const key of dirty) {
        const [sx, sy, sz] = key.split(',').map(Number)
        if (this.loadedChunks[`${sx},${sz}`]) this.setSectionDirty(new Vec3(sx, sy, sz))
      }
    })
  }

  // How far each ray ({ origin, dir }, dir a unit vector) gets before a solid block in the world the workers hold,
  // up to maxDist: a promise of the distances (null before a world is loaded). The first worker answers, between
  // the sections it meshes.
  raycast (rays, maxDist) {
    if (!this.workers.length) return Promise.resolve(null)
    const id = ++this.nextRaycast
    return new Promise(resolve => {
      this.raycasts.set(id, resolve)
      this.workers[0].postMessage({ type: 'raycast', id, rays, maxDist })
    })
  }

  removeColumn (x, z) {
    delete this.loadedChunks[`${x},${z}`]
    for (const worker of this.workers) {
      worker.postMessage({ type: 'unloadChunk', x, z })
    }
    this.whenBoundsReady(() => {
      for (let y = this.minY; y < this.minY + this.worldHeight; y += 16) {
        this.setSectionDirty(new Vec3(x, y, z), false)
        const key = `${x},${y},${z}`
        const mesh = this.sectionMeshs[key]
        if (mesh) {
          this.scene.remove(mesh)
          dispose3(mesh)
        }
        delete this.sectionMeshs[key]
      }
    })
  }

  // fn must not run once a later setVersion() has replaced boundsReady.
  whenBoundsReady (fn) {
    const boundsReady = this.boundsReady
    boundsReady.then(() => {
      if (this.boundsReady === boundsReady) fn()
    })
  }

  setBlockStateId (pos, stateId) {
    for (const worker of this.workers) {
      worker.postMessage({ type: 'blockUpdate', pos, stateId })
    }
    this.setSectionDirty(pos)
    if ((pos.x & 15) === 0) this.setSectionDirty(pos.offset(-16, 0, 0))
    if ((pos.x & 15) === 15) this.setSectionDirty(pos.offset(16, 0, 0))
    if ((pos.y & 15) === 0) this.setSectionDirty(pos.offset(0, -16, 0))
    if ((pos.y & 15) === 15) this.setSectionDirty(pos.offset(0, 16, 0))
    if ((pos.z & 15) === 0) this.setSectionDirty(pos.offset(0, 0, -16))
    if ((pos.z & 15) === 15) this.setSectionDirty(pos.offset(0, 0, 16))
  }

  setSectionDirty (pos, value = true) {
    // Dispatch sections to workers based on position
    // This guarantees uniformity accross workers and that a given section
    // is always dispatched to the same worker
    const hash = mod(Math.floor(pos.x / 16) + Math.floor(pos.y / 16) + Math.floor(pos.z / 16), this.workers.length)
    this.workers[hash].postMessage({ type: 'dirty', x: pos.x, y: pos.y, z: pos.z, value })
    this.sectionsOutstanding.add(`${Math.floor(pos.x / 16) * 16},${Math.floor(pos.y / 16) * 16},${Math.floor(pos.z / 16) * 16}`)
  }

  // Listen for chunk rendering updates emitted if a worker finished a render and resolve if the number
  // of sections not rendered are 0
  waitForChunksToRender () {
    // Must chain on boundsReady so every earlier addColumn has registered
    // its sections before the size check.
    return this.boundsReady.then(() => new Promise((resolve, reject) => {
      if (this.sectionsOutstanding.size === 0) {
        resolve()
        return
      }

      const updateHandler = () => {
        if (this.sectionsOutstanding.size === 0) {
          this.renderUpdateEmitter.removeListener('update', updateHandler)
          resolve()
        }
      }
      this.renderUpdateEmitter.on('update', updateHandler)
    }))
  }
}

module.exports = { WorldRenderer }
