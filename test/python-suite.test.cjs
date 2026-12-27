'use strict'

const assert = require('node:assert/strict')
const {mkdtempSync,rmSync,writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const test = require('node:test')
const {runPythonSuite} = require('./python-suite.cjs')

function check(t,source) {
  const cwd=mkdtempSync(join(tmpdir(),'garden-suite-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  writeFileSync(join(cwd,'example.py'),source)
  return runPythonSuite('example.py',{cwd,env:process.env},()=>{})
}

const one = [
  'import sys, unittest',
  'class Sample(unittest.TestCase):',
  '    def test_isolation(self):',
  '        self.assertTrue(sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode)',
  ''
].join('\n')

test('direct Python verification counts a single test under isolation',t=>{
  assert.equal(check(t,one+'unittest.main()'),1)
})
test('a Python class without the direct entry point cannot pass silently',t=>{
  assert.throws(()=>check(t,one),/missing or empty test result/)
})
test('a successful unittest process that finds no cases still fails verification',t=>{
  // Python 3.12 can exit nonzero for an empty suite. Force this fixture
  // to exit successfully so the test exercises the count check on every host.
  assert.throws(()=>check(t,'import unittest\nunittest.main(exit=False)'),/missing or empty test result/)
})
test('a later process failure overrides a passing test summary',t=>{
  assert.throws(()=>check(t,one+'unittest.main(exit=False)\nsys.exit(7)'),/exited with status 7/)
})
test('a failing result cannot pass even if the Python process exits zero',t=>{
  assert.throws(()=>check(t,one.replace('sys.flags.isolated','False')+'unittest.main(exit=False)'),/unsuccessful test result/)
})
