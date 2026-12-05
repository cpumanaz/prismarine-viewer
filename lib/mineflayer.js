const EventEmitter = require('events')
const { WorldView } = require('../viewer')

const MIN_POSE_MS = 16 // ~60 poses a second at most

module.exports = (bot, { viewDistance = 6, firstPerson = false, port = 3000, prefix = '' }) => {
  const express = require('express')

  const app = express()
  const http = require('http').createServer(app)

  // chunk JSON compresses about 20x; socket.io leaves websocket compression off unless asked
  const io = require('socket.io')(http, { path: prefix + '/socket.io', perMessageDeflate: { threshold: 1024 } })

  const { setupRoutes } = require('./common')
  setupRoutes(app, prefix)

  // Proxies player skins and capes for the browser (textures.minecraft.net
  // sends no CORS headers). Only that host, by texture hash, so it can't be
  // used as an open proxy.
  app.get(prefix + '/texture/:hash([0-9a-f]+)', async (req, res) => {
    try {
      const texture = await fetch(`https://textures.minecraft.net/texture/${req.params.hash}`)
      if (!texture.ok) return res.sendStatus(texture.status === 404 ? 404 : 502)
      res.type('png').send(Buffer.from(await texture.arrayBuffer()))
    } catch (err) {
      res.sendStatus(502)
    }
  })

  const sockets = []
  const primitives = {}

  bot.viewer = new EventEmitter()

  bot.viewer.erase = (id) => {
    delete primitives[id]
    for (const socket of sockets) {
      socket.emit('primitive', { id })
    }
  }

  bot.viewer.drawBoxGrid = (id, start, end, color = 'aqua') => {
    primitives[id] = { type: 'boxgrid', id, start, end, color }
    for (const socket of sockets) {
      socket.emit('primitive', primitives[id])
    }
  }

  bot.viewer.drawLine = (id, points, color = 0xff0000) => {
    primitives[id] = { type: 'line', id, points, color }
    for (const socket of sockets) {
      socket.emit('primitive', primitives[id])
    }
  }

  bot.viewer.drawPoints = (id, points, color = 0xff0000, size = 5) => {
    primitives[id] = { type: 'points', id, points, color, size }
    for (const socket of sockets) {
      socket.emit('primitive', primitives[id])
    }
  }

  io.on('connection', (socket) => {
    socket.emit('version', bot.version)
    sockets.push(socket)

    const worldView = new WorldView(bot.world, viewDistance, bot.entity.position, socket)
    worldView.init(bot.entity.position)

    worldView.on('blockClicked', (block, face, button) => {
      bot.viewer.emit('blockClicked', block, face, button)
    })

    for (const id in primitives) {
      socket.emit('primitive', primitives[id])
    }

    // One pose per burst (a tick can move the bot twice: a look and a step), and at most one per
    // MIN_POSE_MS: a server ticking at 200+ TPS moves the bot hundreds of times a second, more than any
    // screen shows. Always the newest pose; the browser glides between them.
    let poseTimer = null
    let lastPoseSent = 0
    function botPosition () {
      if (poseTimer) return
      poseTimer = setTimeout(sendPosition, Math.max(0, lastPoseSent + MIN_POSE_MS - Date.now()))
    }
    function sendPosition () {
      poseTimer = null
      lastPoseSent = Date.now()
      const packet = { pos: bot.entity.position, yaw: bot.entity.yaw, addMesh: true }
      if (firstPerson) {
        packet.pitch = bot.entity.pitch
      }
      socket.emit('position', packet)
      worldView.updatePosition(bot.entity.position)
    }

    bot.on('move', botPosition)
    worldView.listenToBot(bot)
    socket.on('disconnect', () => {
      bot.removeListener('move', botPosition)
      clearTimeout(poseTimer)
      worldView.removeListenersFromBot(bot)
      sockets.splice(sockets.indexOf(socket), 1)
    })
  })

  http.listen(port, () => {
    console.log(`Prismarine viewer web server running on *:${port}`)
  })

  bot.viewer.close = () => {
    http.close()
    for (const socket of sockets) {
      socket.disconnect()
    }
  }
}
