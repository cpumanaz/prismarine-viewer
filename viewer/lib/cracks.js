// Block-breaking cracks: the destroy_stage_0..9 textures over a block someone is mining, from
// block_destruction packets (mineflayer's blockBreakProgressObserved / End) and from the bot's own digging,
// which the server never echoes to the digger. A stage outside 0..9 ends the cracks on that block.
const THREE = require('three')
const { loadTexture } = globalThis.isElectron ? require('./utils.electron.js') : require('./utils')

class Cracks {
  constructor (scene) {
    this.scene = scene
    this.version = null
    this.materials = []
    this.meshes = new Map() // 'x,y,z' -> mesh
    this.geometry = new THREE.BoxGeometry(1.002, 1.002, 1.002) // just outside the block's faces
  }

  setVersion (version) {
    if (version === this.version) return
    this.version = version
    this.materials = []
    for (let i = 0; i < 10; i++) {
      const material = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, opacity: 0.9 })
      loadTexture(`textures/${version}/blocks/destroy_stage_${i}.png`, texture => {
        texture.magFilter = THREE.NearestFilter
        texture.minFilter = THREE.NearestFilter
        material.map = texture
        material.needsUpdate = true
      })
      this.materials.push(material)
    }
    for (const key of [...this.meshes.keys()]) this.remove(key)
  }

  set ({ x, y, z }, stage) {
    const key = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
    if (!(stage >= 0 && stage <= 9) || !this.materials.length) return this.remove(key)
    let mesh = this.meshes.get(key)
    if (!mesh) {
      mesh = new THREE.Mesh(this.geometry, this.materials[stage])
      mesh.position.set(Math.floor(x) + 0.5, Math.floor(y) + 0.5, Math.floor(z) + 0.5)
      mesh.renderOrder = 1
      this.scene.add(mesh)
      this.meshes.set(key, mesh)
    }
    mesh.material = this.materials[stage]
  }

  remove (key) {
    const mesh = this.meshes.get(key)
    if (!mesh) return
    this.scene.remove(mesh)
    this.meshes.delete(key)
  }
}

module.exports = { Cracks }
