'use strict'

const assert = require('node:assert/strict')
const {test} = require('node:test')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const {verify} = require('../setup/status.cjs')
const {pluginAlias,schema} = require('../config.schema.json')
const text = path => readFileSync(join(__dirname,'..',path),'utf8')
const guide = text('docs/INSTALL.md')

test('the local check table gives a next step for every host result',()=>{
  // Read the message keys without invoking the Bluetooth check.
  const messages = text('setup/check_host.py').match(/^MESSAGES\s*=\s*\{([\s\S]*?)^\}/m)[1]
  const keys = Array.from(messages.matchAll(/^\s*['"]([a-z-]+)['"]:/gm), m=>m[1])
  const rows = Array.from(guide.matchAll(/^\| `([a-z-]+)` \| (\S[^|\n]*) \|$/gm), m=>m[1])
  assert.ok(keys.includes('selection-needed'))
  assert.deepEqual(rows.sort(),keys.sort())
})

test('both documented setup routes use the shipped helpers and the correct Python options',()=>{
  const {files}=require('../package.json')
  for(const [result,heading,script,flags] of [
    ['check-discovery','direct-discovery','find_timer','-ISB'],
    ['selection-needed','optional-bluez-discovery','bluez_select','-IB']
  ]){
    const file='setup/'+script+'.py'
    assert.ok(files.includes(file))
    assert.ok(guide.split('\n').some(line=>line.startsWith('| `'+result+'` |')&&line.includes('(#'+heading+')')))
    assert.equal(guide.split('\n').filter(line=>line.endsWith(file+' --find')).join(''),
      '/usr/bin/python3 '+flags+' '+file+' --find')
  }
})

test('basic form labels and values match a simulated status-only enrollment',async()=>{
  const name = 'GL7001A--'+'A'.repeat(7)
  const seen = {name,address:Array(6).fill('C1').join(':'),addressType:'random',seenAt:1000}
  const {platform,...settings} = await verify(JSON.stringify(seen),'STATUS '+name,1001,()=>({
    binding:{address:seen.address,addressType:seen.addressType,control:false},
    sample:async()=>({verified:true,mode:'idle',active:false,seconds:0}),
    close(){}
  }))
  assert.equal(platform,pluginAlias)
  assert.equal(settings.enabled,true)
  assert.equal(settings.enableControl,false)
  const rows = Array.from(guide.matchAll(/^\| \*\*([^*]+)\*\* \| `(\w+)` \| ([^|\n]+) \|$/gm))
  assert.deepEqual(rows.map(m=>m[2]).sort(),Object.keys(settings).sort())
  for(const [,title,field,value] of rows){
    assert.equal(title,schema.properties[field].title)
    if(field==='address'||field==='addressType'){
      // A sample binding or fixed address type must never become a default.
      assert.doesNotMatch(value,/\b(?:public|random|(?:[0-9a-f]{2}:){5}[0-9a-f]{2})\b/i)
    }else assert.equal(value,'`'+settings[field]+'`',field)
  }
})

test('the optional BlueZ check precedes entering a name and stays out of the practice editor',()=>{
  const config=text('docs/CONFIG.md'), template=text('demo/editor.html')
  const guideSection=guide.split('### Optional BlueZ discovery\n')[1].split('\n### ')[0]
  const check='/usr/bin/python3 -IB setup/bluez_select.py --check-bindings'
  assert.ok(guideSection.includes(check))
  assert.ok(guideSection.indexOf(check)<guideSection.indexOf('setup/bluez_select.py --find'))
  assert.match(guideSection,/bindings-ready.*Gio and GLib/)
  assert.match(guideSection,/bindings-unavailable.*stop new setup/)
  assert.match(config,/Check BlueZ support.*before entering a timer name/)
  assert.ok(template.indexOf('id="gg-check-host"')<template.indexOf('id="gg-check-bluez"'))
  for(const page of [template,text('homebridge-ui/public/index.html')]){
    assert.match(page,/<div id="gg-bluez-check" hidden>/)
    assert.match(page,/id="gg-check-bluez" disabled[\s\S]*Check BlueZ support/)
    assert.match(page,/<details id="gg-scanner-help" hidden>/)
    assert.ok(page.indexOf('id="gg-check-bluez"')<page.indexOf('id="gg-identifier"'))
  }
  assert.doesNotMatch(text('demo/Galcon-Plugin-Config.html'),/id="gg-(?:check-bluez|bluez-check|scanner-help|identifier)"/)
})

test('the optional BlueZ check asks only the existing local bus about registration',()=>{
  const section=guide.split('### Optional BlueZ discovery\n')[1].split('\n### ')[0]
  const address=text('setup/bluez_select.py').match(/^BUS = '(unix:path=\/[^']+)'$/m)[1]
  const commands=Array.from(section.matchAll(/~~~sh\n([\s\S]*?)\n~~~/g),m=>m[1])
  assert.equal(commands.length,4)
  assert.equal(commands[0],'/usr/bin/python3 -IB setup/bluez_select.py --check-discovery-support')
  assert.match(section,/bluez-registered.*permission and range/)
  assert.match(section,/bluez-absent.*unregistered/)
  assert.match(section,/bindings-unavailable.*Registration was not checked/)
  assert.ok(commands[1].endsWith(' --check-bindings'))
  assert.equal(commands[2].replace(/\\\n/g,' ').replace(/\s+/g,' '),
    '[ -S '+address.slice('unix:path='.length)+' ] && /usr/bin/busctl --address='+address+
    ' --auto-start=no --allow-interactive-authorization=no --no-pager --timeout=2s'+
    ' call org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus NameHasOwner s org.bluez')
  assert.ok(commands[3].endsWith(' --find'))
  assert.match(section,/`b true`.*permission/)
  assert.match(section,/`b false`.*installed/)
})

test('second scanner instructions keep the scan and final status result on the right hosts',()=>{
  const section=guide.split('### Use a second Linux scanner\n')[1].split('\n### ')[0]
  assert.deepEqual(Array.from(section.matchAll(/~~~sh\n([\s\S]*?)\n~~~/g),m=>m[1]),
    ['node setup/status.cjs --from-scanner'])
  assert.match(section,/selection-needed.*own working radio/)
  assert.match(section,/synchronized clocks/)
  assert.match(section,/Wait at the .*FIND[\s\S]*--from-scanner[\s\S]*Ready for a fresh scan[\s\S]*12-second search/)
  assert.match(section,/independent record.*inputs are hidden/)
  assert.match(section,/Idle verified.*Private status result.*Never paste the scanner line/)
  assert.match(section,/within 90 seconds/)
  for(const page of ['README.md','docs/CONFIG.md','SECURITY.md'])
    assert.ok(text(page).includes('INSTALL.md#use-a-second-linux-scanner'),page)
  assert.match(text('setup/status.cjs'),/Ready for a fresh scan/)
  assert.ok(require('../package.json').files.includes('setup/status.cjs'))
})
