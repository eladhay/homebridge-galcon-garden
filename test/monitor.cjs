'use strict'

// Let the real controller choose its own refresh times. No client polls the
// valve or advances the display. Only the clock and the timer are simulated.
const assert = require('node:assert/strict')
const {readFileSync} = require('node:fs')
const {runInNewContext} = require('node:vm')
const source = readFileSync(require.resolve('../valve'), 'utf8')

function harness(delays) {
  let now = 0
  const events = new Set()
  function schedule(callback, ms) {
    const event = { when: now + ms, callback, unref() {} }
    events.add(event)
    return event
  }
  // Keep the synthetic timers local to valve.js. The rest of Node retains
  // its own event loop, including the parent verification process's timeout.
  const context = { module: {}, AbortController, setTimeout: schedule, clearTimeout: e => events.delete(e) }
  runInNewContext(source, context, { filename: 'valve.js' })
  const {Valve} = context.module.exports
  return async seconds => {
    assert.equal(events.size, 0)
    now = 0
    let sequence = 0, end = 0, refreshes = 0, reports = 0, previous = Infinity, last
    const writes = []
    const io = {
      localCountdown: true,confirmsManualLimit:()=>true, followManual: true, ready: true, homeSession: true,
      async sample() {
        now += delays[sequence % delays.length]
        const left = Math.max(0, Math.ceil((end - now) / 1000))
        return { verified: true, sequence: ++sequence, at: now, seconds: left,
          mode: left ? 'manual' : 'idle', active: left > 0 }
      },
      async request(op) {
        assert.equal(op.action, 'start')
        assert.equal(op.seconds, seconds)
        assert.equal(writes.length, 0)
        writes.push(op.action)
        end = now + seconds * 1000
      }
    }
    const valve = new Valve(io, seconds, value => {
      reports++
      last = value
    }, () => now, 8500, 10800)
    // Assert outside onChange so the controller cannot catch an assertion
    // and replace it with an unknown-state report.
    function checkReport() {
      assert.equal(reports, refreshes + 1, 'one report per refresh')
      assert.ok(last)
      assert.equal(last.active, end > now)
      assert.equal(last.mode, end > now ? 'manual' : 'idle')
      assert.equal(last.seconds, Math.max(0, Math.ceil((end - now) / 1000)))
      assert.ok(last.seconds < previous)
      previous = last.seconds
    }
    try {
      await valve.setActive(1)
      checkReport()
      assert.equal(last.mode, 'manual')
      while (last.active) {
        assert.ok(++refreshes <= seconds / 5, 'refresh loop did not converge')
        assert.equal(events.size, 1)
        const [next] = events
        events.delete(next)
        assert.ok(next.when > now && next.when <= now + 11500)
        now = next.when
        next.callback()
        assert.equal(valve.pending?.kind, 'read')
        await valve.pending.result
        checkReport()
      }
      assert.deepEqual(writes, ['start'])
      assert.equal(last.mode, 'idle')
      assert.equal(sequence, refreshes + 2) // preflight, post-command readback and automatic checks
      assert.ok(now >= end && now <= end + 5500)
      assert.equal(events.size, 0)
      return refreshes
    } finally {
      valve.close()
    }
  }
}

async function exercise() {
  let runs = 0, reads = 0
  for (const delays of [[0], [1200], [100, 1950, 350, 0, 1800, 225, 755]]) {
    const run = harness(delays)
    for (let minutes = 1; minutes <= 180; minutes++) {
      try {
        reads += await run(minutes * 60)
        runs++
      } catch (cause) {
        throw new Error('Monitor failed at ' + minutes + ' min with delays ' + delays.join(', '), { cause })
      }
    }
  }
  assert.equal(runs, 540)
  console.log(JSON.stringify({ synthetic: true, virtualClock: true, runs, reads }))
}
let finished = false
process.on('beforeExit', () => {
  if (!finished) {
    console.error('Monitor stopped before the last simulated expiry')
    process.exitCode = 1
  }
})
exercise().then(() => { finished = true }, error => {
  finished = true
  console.error(error)
  process.exitCode = 1
})
