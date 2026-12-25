'use strict'

const {spawnSync} = require('node:child_process')

// Direct execution preserves the per-file interpreter and import isolation.
// A missing unittest.main() or zero collected cases can also exit successfully.
function runPythonSuite(file,{cwd,env},report=text=>process.stderr.write(text)) {
  const {error,status,signal,stderr}=spawnSync(env.PYTHON || 'python3',['-ISB',file],{
    cwd,env,encoding:'utf8',stdio:['ignore','inherit','pipe'],timeout:90000
  })
  if(stderr)report(stderr)
  if(error)throw error
  if(signal)throw new Error(file+' stopped by '+signal)
  if(status!==0)throw new Error(file+' exited with status '+status)
  const counts=[...stderr.matchAll(/^Ran (\d+) tests? in [\d.]+s\r?$/gm)]
  if(counts.length!==1 || Number(counts[0][1])===0)
    throw new Error(file+' has a missing or empty test result')
  if(!/^OK(?: \([^\r\n]*\))?$/.test(stderr.trimEnd().split('\n').pop()))
    throw new Error(file+' has an unsuccessful test result')
  return Number(counts[0][1])
}

module.exports={runPythonSuite}
