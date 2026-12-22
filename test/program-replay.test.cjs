'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { replay, checkEnabledControls } = require('./program-replay.cjs')

// Entirely fictional times. The test is independent of the Bluetooth decoder.
const points = [[0,0],[170,530],[370,330],[550,150],[790,0]]
test('offline program rehearsal publishes each observed remaining time and blocks every Start and Stop',async()=>{
  const result=await replay(points)
  assert.deepEqual(result,{
    displayed:[0,530,330,150,0], reads:5, blockedHome:10, blockedDirect:3, requests:0
  })
})

test('offline rehearsal requires two idle points and an internally consistent countdown',async()=>{
  for(const bad of [[],Array(5),points.slice(0,-1),points.slice(1),points.slice(0,3).concat(points.slice(-1)),
    [[0,0],[170,530],[370,530],[550,150],[790,0]],
    [[0,0],[170,530],[370,360],[550,150],[790,0]],
    [[0,0],[170,530],[370,330],[550,150],[567,0]],
    [[0,0],[170,11090],[370,10890],[550,10710],[11390,0]],
    [[0,0],[170,530],[370,330],[550,150.1],[790,0]],
    [[0,0],[170,530],[370,330],[550,150,1],[790,0]]]){
    await assert.rejects(replay(bad),/trace/)
  }
})

test('a fresh Start or Stop checks status with manual control enabled, then protects unknown and scheduled runs',async()=>{
  const results=await checkEnabledControls(points)
  assert.deepEqual(results.filter(r=>r.command).map(r=>r.command),['stop','start'])
  for(const value of [0,1]){
    const blocked=results.filter(r=>r.value===value && !r.command)
    assert.deepEqual(blocked.map(r=>r.initial),['unknown','program','unknown','program','unknown','program'])
    assert.ok(blocked.every(r=>r.samples===1))
  }
})
