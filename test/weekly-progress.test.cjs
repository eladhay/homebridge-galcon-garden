'use strict'
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const test = require('node:test')
const { exerciseProgress } = require('./weekly-progress.cjs')

// These times, bytes and artificial receipts are independent of field data.
// No pre-labelled active states enter the Python study.
const input = `
import sys, json
sys.path.insert(0, 'diagnostics')
from weekly_progress import WeeklyProgress

def observations(mode):
    trial = WeeklyProgress(18000, 720)
    for index, offset in enumerate((-120, 60, 120, 180, 240, 750), 1):
        left = 720-offset if 0 < offset < 720 else 0
        if mode == 'freeze' and index == 5:
            left += 60
        manual = int(mode == 'manual' and index == 5)
        frame = bytes([89 if left else 88, manual, 0, left//60, left%60, 67, 0])
        if mode == 'lost' and index == 5:
            frame = None
        at = 18000 + offset
        began = None if mode == 'receipt' else at-3
        try:
            result = trial.add_frame(index, at, frame, began=began)
        except ValueError:
            result = ('rejected', None)
        yield [offset+120, *result]

print(json.dumps({mode:list(observations(mode)) for mode in
                  ('complete', 'receipt', 'lost', 'freeze', 'manual')}))
`
const cases = JSON.parse(execFileSync(process.env.PYTHON || 'python3',['-ISB','-c',input],
  {cwd:join(__dirname,'..'),encoding:'utf8',timeout:10000}))
for (const [mode,rows] of Object.entries(cases)) {
  test('provisional Weekly display denies control for simulated case '+mode,async()=>{
    const clean=mode==='complete', receipt=mode==='receipt'
    const phases=['baseline','pending','pending','estimate',
      clean || receipt ? 'estimate' : 'rejected',
      clean ? 'idle' : receipt ? 'idle-receipt' : 'rejected']
    assert.deepEqual(rows.map(r=>r[1]),phases)
    const displayed=[0,null,null,540,clean || receipt ? 480 : null,clean ? 0 : null]
    assert.deepEqual(await exerciseProgress(rows),{displayed,reads:6,writes:0,blocked:12})
  })
}

test('the first possible scheduled reading at the idle cache boundary cannot reuse Off',async()=>{
  // An earlier idle remains eligible for display for less than 15 seconds.
  // At exactly 15 seconds, an inconclusive sample must surface a fault.
  const rows=[[0,'baseline',0],[15,'pending',null],[45,'pending',null],
    [75,'estimate',60],[135,'idle-receipt',null]]
  assert.deepEqual(await exerciseProgress(rows),
    {displayed:[0,null,null,60,null],reads:5,writes:0,blocked:10})
})
