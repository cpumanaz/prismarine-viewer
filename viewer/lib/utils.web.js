/* global XMLHttpRequest, document */
const THREE = require('three')

const textureCache = {}
// onError: called instead of cb when the texture cannot be loaded (cb is never called then)
function loadTexture (texture, cb, onError) {
  if (!textureCache[texture]) {
    // textures.minecraft.net sends no CORS headers: player skins go through the
    // server's proxy route (lib/mineflayer.js)
    const url = texture.replace(/^https?:\/\/textures\.minecraft\.net\/texture\//, 'texture/')
    textureCache[texture] = new Promise(resolve => new THREE.TextureLoader().load(url, resolve, undefined, () => resolve(null)))
  }
  textureCache[texture].then(t => { if (t) cb(t); else if (onError) onError() })
}

const pixelCache = {}
function loadPixels (texture, cb) {
  if (!pixelCache[texture]) {
    pixelCache[texture] = new Promise(resolve => new THREE.TextureLoader().load(texture, ({ image }) => {
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      canvas.getContext('2d').drawImage(image, 0, 0)
      resolve(canvas.getContext('2d').getImageData(0, 0, image.width, image.height))
    }))
  }
  pixelCache[texture].then(cb)
}

// raw: hand back the text unparsed, for a caller that only passes it on to workers
function loadJSON (url, callback, { raw = false, onError } = {}) {
  const xhr = new XMLHttpRequest()
  xhr.open('GET', url, true)
  xhr.responseType = raw ? 'text' : 'json'
  xhr.onload = function () {
    const status = xhr.status
    if (status === 200) {
      callback(xhr.response)
    } else if (onError) {
      onError()
    } else {
      throw new Error(url + ' not found')
    }
  }
  if (onError) xhr.onerror = onError
  xhr.send()
}

module.exports = { loadTexture, loadPixels, loadJSON }
