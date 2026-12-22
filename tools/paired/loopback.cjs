'use strict'

// Require before the host and controller in a disposable test process.
// A client can only connect to a listener started by this process.
const assert = require('node:assert/strict')
const net = require('node:net')
const listeners = new Map()
const listen = net.Server.prototype.listen
const connect = net.Socket.prototype.connect
const local = host => host === '127.0.0.1' || host === '::1'
net.Server.prototype.listen = function(port,host,...rest) {
  assert.ok(port === 0 && local(host), 'Only temporary loopback listeners')
  this.prependOnceListener('listening', () => {
    const addr = this.address()
    assert.ok(local(addr.address))
    listeners.set(addr.port,addr.address)
    this.once('close',()=>listeners.delete(addr.port))
  })
  return listen.call(this,port,host,...rest)
}
net.Socket.prototype.connect = function(...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  const {port,host} = typeof options === 'object' ? options : {port:args[0],host:args[1]}
  assert.ok(!options?.path && !options?.socketPath)
  assert.ok(local(host) && listeners.get(port)===host,'Only test listeners')
  return connect.apply(this,args)
}
require('node:dgram').createSocket = () => {throw Error('No UDP')}
require('node:module').syncBuiltinESMExports()
module.exports = listeners
