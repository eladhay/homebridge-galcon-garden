'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const supports = require('../tools/paired/host.cjs')

test('the new Homebridge fixture respects its own Node floor and keeps the older fixture', () => {
  for (const [node, prior, current] of [
    ['20.19.0', false, false], ['22.11.0', false, false], ['22.12.0', true, false],
    ['22.19.1', true, false], ['22.20.0', true, true], ['24.3.0', true, true],
    ['25.0.0', false, false], ['26.0.0', true, true],
  ]) {
    assert.equal(supports('2.5.1', node), prior)
    assert.equal(supports('2.6.0', node), current)
  }
  assert.equal(supports('1.8.4', '20.7.0'), true)
  for (const version of ['2.6.1', '2.6.0-beta.1', 'latest', undefined]) {
    assert.equal(supports(version, '26.0.0'), false)
  }
  for (const node of ['22', '22.20', '22.20.0-rc.1', '22.20.0\n', undefined]) {
    assert.equal(supports('2.6.0', node), false)
  }
})
