// eslint-disable-next-line no-unused-vars
const webpack = require('webpack')
const path = require('path')
// const BundleAnalyzerPlugin = require('webpack-bundle-analyzer').BundleAnalyzerPlugin

// Minify the index.js by removing unused minecraft data. Since the worker only needs to do meshing,
// we can remove all the other data unrelated to meshing.
const blockedIndexFiles = ['blocksB2J', 'blocksJ2B', 'blockMappings', 'steve', 'recipes']
const allowedWorkerFiles = ['blocks', 'blockCollisionShapes', 'tints', 'blockStates',
  'biomes', 'features', 'version', 'legacy', 'versions', 'version', 'protocolVersions']

const indexConfig = {
  entry: './lib/index.js',
  mode: 'production',
  output: {
    path: path.resolve(__dirname, './public'),
    filename: './index.js'
  },
  resolve: {
    fallback: {
      zlib: false
    }
  },
  module: {
    rules: [
      {
        // three declares sideEffects: false, but examples/js scripts work by attaching to the THREE global
        test: /three[/\\]examples[/\\]js/,
        sideEffects: true
      }
    ]
  },
  plugins: [
    new webpack.DefinePlugin({
      'process.env.LOCAL_ASSET_VERSIONS': JSON.stringify(process.env.LOCAL_ASSET_VERSIONS || '')
    }),
    // fix "process is not defined" error:
    new webpack.ProvidePlugin({
      process: 'process/browser'
    }),
    new webpack.ProvidePlugin({
      Buffer: ['buffer', 'Buffer']
    }),
    new webpack.NormalModuleReplacementPlugin(
      // eslint-disable-next-line
      /viewer[\/|\\]lib[\/|\\]utils/,
      './utils.web.js'
    )
    // new BundleAnalyzerPlugin()
  ],
  externals: [
    function (req, cb) {
      if (req.context.includes('minecraft-data') && req.request.endsWith('.json')) {
        const fileName = req.request.split('/').pop().replace('.json', '')
        if (blockedIndexFiles.includes(fileName)) {
          cb(null, [])
          return
        }
      }
      cb()
    }
  ]
}

// The worker bundles minecraft-data for these versions only: all of it is 118 MiB, these few MiB.
// WORKER_VERSIONS=all keeps everything. 1.16.2 is where models.js takes its tints from.
const workerVersions = (process.env.WORKER_VERSIONS || '26.1,26.2,26.3').split(',')
const dataPaths = require('minecraft-data/minecraft-data/data/dataPaths.json').pc
const workerDataDirs = new Set([...workerVersions, '1.16.2'].flatMap(v => Object.values(dataPaths[v] || {})))
const keepWorkerData = (request) => {
  if (workerVersions.includes('all')) return true
  const dir = request.split('/').slice(-3, -1).join('/') // e.g. pc/26.3
  return dir.endsWith('/common') || workerDataDirs.has(dir)
}

const workerConfig = {
  entry: './viewer/lib/worker.js',
  mode: 'production',
  output: {
    path: path.join(__dirname, '/public'),
    filename: './worker.js'
  },
  resolve: {
    // no code generated at run time, so the viewer runs under a CSP without 'unsafe-eval':
    // both packages compile functions from strings when loaded, and the mesher uses neither
    alias: {
      'protodef-validator$': path.resolve(__dirname, 'viewer/lib/stubs/protodef-validator.js'),
      'prismarine-nbt$': path.resolve(__dirname, 'viewer/lib/stubs/prismarine-nbt.js')
    },
    fallback: {
      zlib: false
    }
  },
  plugins: [
    new webpack.DefinePlugin({
      'process.env.LOCAL_ASSET_VERSIONS': JSON.stringify(process.env.LOCAL_ASSET_VERSIONS || '')
    }),
    // fix "process is not defined" error:
    new webpack.ProvidePlugin({
      process: 'process/browser'
    }),
    new webpack.ProvidePlugin({
      Buffer: ['buffer', 'Buffer']
    })
  ],
  externals: [
    function (req, cb) {
      if (req.context.includes('minecraft-data') && req.request.endsWith('.json')) {
        const fileName = req.request.split('/').pop().replace('.json', '')
        if (!allowedWorkerFiles.includes(fileName) || !keepWorkerData(req.request)) {
          cb(null, [])
          return
        }
      }
      cb()
    }
  ]
}

module.exports = [indexConfig, workerConfig]
