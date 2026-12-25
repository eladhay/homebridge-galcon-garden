'use strict'

// The fast, hardware-free verification suite used locally and by CI.
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {existsSync, readdirSync} = require('node:fs')
const {join, resolve} = require('node:path')
const {pathToFileURL} = require('node:url')
const {runPythonSuite} = require('./python-suite.cjs')
const root = resolve(__dirname,'..')
const hb = resolve(process.env.HOMEBRIDGE_ROOT || '/usr/local/lib/node_modules/homebridge')
const py = process.env.PYTHON || 'python3'
const env = {...process.env, HOMEBRIDGE_ROOT:hb, TZ:'UTC'}
function run(command,...args) {
  // The complete JavaScript suite includes several real-time HAP waits.
  // This watchdog covers the whole batch, independent of device deadlines.
  const timeout = command === process.execPath && args[0] === '--test' ? 180000 : 90000
  execFileSync(command,args,{env,cwd:root,stdio:'inherit',timeout})
}
function files(folder,pattern){
  return readdirSync(join(root,folder)).filter(f=>pattern.test(f)).sort().map(f=>join(folder,f))
}
async function verify(){
  const api = ['dist/api.js','lib/api.js'].map(k=>join(hb,k)).find(existsSync)
  assert.ok(api,'Set HOMEBRIDGE_ROOT to a Homebridge package directory')
  const {HomebridgeAPI}=await import(pathToFileURL(api))
  console.log('Node',process.version,'Homebridge',new HomebridgeAPI().serverVersion)
  const js=['test','demo'].flatMap(d=>files(d,/\.test\.cjs$/))
  const python=['test','diagnostics'].flatMap(d=>files(d,/^test_.*\.py$/))
  assert.ok(js.length && python.length)
  run(process.execPath,'--test',...js)
  // Each file needs a direct unittest.main() entry point. Python includes
  // explicit skips in its reported count and lists them in the summary.
  let cases=0
  for(const suite of python)cases+=runPythonSuite(suite,{cwd:root,env})
  console.log('Python cases reported',cases,'in',python.length,'files')
  const checks=await require('./smoke.cjs').exercise(HomebridgeAPI)
  console.log('In-memory valve checks passed',checks.length)
  for(const suite of ['onboarding','countdown','monitor','cache','packed']){
    run(process.execPath,'test/'+suite+'.cjs')
  }
  // Compare the generated output in memory, leaving the checkout untouched.
  run(py,'-ISB','-c',`from pathlib import Path
import runpy
build=runpy.run_path("demo/build.py")
build["hoobs_editor"]()  # Also validate the inline variant without user file controls.
for name,render in [("target","render"),("editor","host_editor"),("preview","preview_host"),("weather","rain_page")]:
    if Path(build[name]).read_bytes()!=build[render]().encode("utf8"):
        raise SystemExit("Stale bundle. Run python3 -ISB demo/build.py and include the generated output.")
print("Demo and editor match the sources.")`)
}
verify().catch(error=>{console.error(error.message);process.exitCode=1})
