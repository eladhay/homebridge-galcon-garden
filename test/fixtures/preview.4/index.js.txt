'use strict'
const { register } = require('./platform')
const { Adapter } = require('./transport')
const { durationSettings } = require('./valve')

// Entry point for a normal Homebridge platform. No special launch flag is required.
// The adapter stays dormant until a binding and explicit status consent are present.
function makeAdapter(config, host = process.platform, start) {
  if (config.enabled !== true) return null
  if (host !== 'linux') throw Error('Linux required')
  durationSettings(config)
  const adapter = new Adapter(config, start)
  adapter.homeSession = true
  return adapter
}
module.exports = api => register(api, makeAdapter)
module.exports.makeAdapter = makeAdapter
