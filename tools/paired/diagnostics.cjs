'use strict'

const assert = require('node:assert/strict')
module.exports = function warnings(stderr,mode,hb) {
  // The isolated legacy host may lack its optional Matter module.
  let lines = stderr.split(/\r?\n/).filter(Boolean)
  if (/^\(node:\d+\) ExperimentalWarning: The flag --allow-net is under experimental phase\.$/.test(lines[0]) &&
      lines[1]?.startsWith('(Use `node --trace-warnings')) lines = lines.slice(2)
  if (hb.version === '1.8.4' && lines[0]?.startsWith('Error importing hap-matter-bridge reason:') &&
      lines[0].includes('Cannot find module') && lines[0].includes('hap-matter-bridge.node')) {
    const end = lines.indexOf('}')
    assert.ok(end>0 && end<45 && lines.slice(0,end).some(l=>l.includes('MODULE_NOT_FOUND')))
    lines = lines.slice(end+1)
  }
  if (lines.length) {
    // Keep the failure strict without disclosing client or pairing data.
    const pairing=lines.length===1 &&
      /^getA: client key length [0-9]+ is less than the recommended 256 bits$/.test(lines[0])
    const category=pairing?'pairing-length':
      lines.some(line=>line.includes('Error when sending event notifications'))?'events':
      lines.some(line=>line.includes('HAP-NodeJS WARNING:'))?'characteristic':
      lines.some(line=>/^\(node:\d+\) \w+Warning:/.test(line))?'runtime':'unclassified'
    const error=Error('Unexpected test host diagnostics · '+mode+' · '+category+' · lines '+lines.length)
    error.category=category
    throw error
  }
}
