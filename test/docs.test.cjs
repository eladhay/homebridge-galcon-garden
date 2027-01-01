'use strict'

const assert = require('node:assert/strict')
const {test} = require('node:test')
const {readFileSync} = require('node:fs')
const {dirname,join,normalize} = require('node:path')
const pkg = require('../package.json')
const shipped = new Set([...pkg.files,'package.json'])
const text = path => readFileSync(join(__dirname,'..',path),'utf8')

test('the private package, README and GitHub name the same author and three support destinations',()=>{
  const profile='https://github.com/eladhay'
  const providers=[
    ['github','GitHub Sponsors','https://github.com/sponsors/eladhay'],
    ['paypal','PayPal','https://paypal.me/eladhay'],
    ['kofi','Ko-fi','https://ko-fi.com/eladhay']
  ]
  assert.equal(pkg.private,true)
  assert.deepEqual(pkg.author,{name:'Elad Hayun',url:profile})
  const badge='Author · '+pkg.author.name+' (eladhay)'
  assert.equal(pkg.funding.length,providers.length)
  assert.deepEqual(Object.fromEntries(pkg.funding.map(({type,url})=>[type,url])),
    Object.fromEntries(providers.map(([type,,url])=>[type,url])))
  const readme=text('README.md')
  assert.equal(readme.split('\n')[2],'[<kbd>'+badge+'</kbd>]('+profile+') · [Sponsor](#support-development)')
  const support=readme.split('\n## Support development\n')[1]
  for(const [,label,url] of providers)assert.ok(support.includes('['+label+']('+url+')'),label)
  // GitHub has native provider keys for Sponsors and Ko-fi. PayPal is a custom URL.
  assert.deepEqual(text('.github/FUNDING.yml').trim().split(/\r?\n/).sort(),
    ['custom: ["https://paypal.me/eladhay"]','github: [eladhay]','ko_fi: eladhay'])
  for(const file of ['homebridge-ui/public/index.html','demo/Galcon-Plugin-Config.html']){
    const row=text(file).split('id="gg-project"')[1].split('</section>')[0]
    const links=Array.from(row.matchAll(/<a href="([^"]+)" rel="noopener noreferrer" target="_blank" referrerpolicy="no-referrer">([^<]+)<\/a>/g),
      ([,url,label])=>[label,url])
    assert.deepEqual(links,[[badge,profile],...providers.map(([,label,url])=>[label,url])],file)
    assert.equal(row.match(/<a\b/g).length,4)
    assert.doesNotMatch(row,/<(?:img|script|iframe|form|button|link)\b|\bon\w+\s*=/i)
  }
})

test('the package ships the project MIT license and the separate UI notice',()=>{
  assert.equal(pkg.license,'MIT')
  for(const file of ['LICENSE','homebridge-ui/vendor/LICENSE'])assert.ok(shipped.has(file),file)
  const license=text('LICENSE')
  assert.ok(license.startsWith('MIT License\n\nCopyright (c) 2026 '+pkg.author.name+' (eladhay)\n'))
  assert.match(license,/Permission is hereby granted, free of charge/)
  assert.match(license,/THE SOFTWARE IS PROVIDED "AS IS"/)
  assert.ok(text('README.md').includes('[MIT license](LICENSE)'))
})

test('time-left help covers stopping in both permission modes',()=>{
  const help=text('demo/editor.html').match(/<p id="gg-countdown-help">([^<]+)<\/p>/)?.[1]
  const guide=text('docs/CONFIG.md').split('## Read time left once\n')[1].split('\n## ')[0].replaceAll('**','')
  for(const section of [help,guide]){
    assert.match(section,/Use Stop (?:now|immediately) if available/)
    assert.match(section,/Status only, Home can(?:not|[’']t) stop watering/)
    assert.match(section,/local shutoff/)
  }
})

test('the shipped Markdown links point to included files and current headings',()=>{
  for(const doc of pkg.files.filter(s=>s.endsWith('.md'))){
    for(const [,url] of text(doc).matchAll(/\]\(([^)]+)\)/g)){
      if(url.startsWith('https://'))continue
      const [path,fragment]=url.split('#')
      const file=path?normalize(join(dirname(doc),path)):doc
      assert.ok(shipped.has(file),doc+' missing '+url)
      if(fragment){
        const headings=Array.from(text(file).matchAll(/^#{1,6} (.+)$/gm),
          ([,h])=>h.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu,'').replaceAll(' ','-'))
        assert.ok(headings.includes(fragment),doc+' missing heading '+url)
      }
    }
  }
})

test('all screenshots are embedded, shipped and nonempty PNGs with reviewed dimensions',()=>{
  const images=doc=>new Set(Array.from(text(doc).matchAll(/!\[[^\]\r\n]*\]\(([^)\r\n]+)\)/g),
    ([,url])=>normalize(join(dirname(doc),url))))
  const readme=images('README.md')
  const used=new Set([...shipped].filter(path=>path.endsWith('.md')).flatMap(path=>[...images(path)]))
  const expected=new Map(Object.entries({
    "docs/images/cyclic-draft.png": [
        1344,
        1658
    ],
    "docs/images/child-switch.png": [766, 41],
    "docs/images/receipt-pending.png": [676, 1930],
    "docs/images/receipt-earlier.png": [676, 264],
    "docs/images/receipt-requested.png": [676, 264],
    "docs/images/receipt-unconfirmed.png": [1232, 224],
    "docs/images/schedule-allow.png": [616, 92],
    "docs/images/schedule-keep.png": [616, 128],
    "docs/images/schedule-off.png": [616, 92],
    "docs/images/rain-status.png": [1232, 622],
    "docs/images/timer-response.png": [1232, 458],
    "docs/images/history-setup.png": [1232, 760],
    "docs/images/first-plan-first.png": [408, 922],
    "docs/images/first-plan-short.png": [408, 809],
    "docs/images/first-plan-match.png": [408, 790],
    "docs/images/return-weekly.png": [1164, 328],
    "docs/images/return-cyclic.png": [1164, 446],
    "docs/images/permission-summary.png": [1232, 396],
    "docs/images/saved-weather-review.png": [1060, 470],
    "docs/images/saved-weather-match.png": [1112, 1454],
    "docs/images/saved-weather-result.png": [1108, 468],
    "docs/images/saved-weather-decision.png": [1060, 348],
    "docs/images/history-linked.png": [1232, 430],
    "docs/images/history-pending.png": [1232, 602],
    "docs/images/cyclic-tomorrow.png": [374, 649],
    "docs/images/cyclic-delay-today.png": [374, 688],
    "docs/images/cyclic-delay-tomorrow.png": [374, 688],
    "docs/images/cyclic-return.png": [374, 649],
    "docs/images/cycle-pending.png": [276, 80],
    "docs/images/weekly-restored.png": [276, 99],
    "docs/images/link-timer.png": [
        1344,
        2392
    ],
    "docs/images/manual-control.png": [
        1344,
        1684
    ],
    "docs/images/pause-coverage.png": [
        1344,
        1156
    ],
    "docs/images/pause-until.png": [
        1344,
        1018
    ],
    "docs/images/program-rain.png": [
        1242,
        1794
    ],
    "docs/images/rain-hours.png": [
        1344,
        1184
    ],
    "docs/images/stored-program.png": [
        1344,
        1224
    ],
    "docs/images/time-left.png": [
        1232,
        560
    ],
    "docs/images/weekly-compare.png": [
        1344,
        1118
    ],
    "docs/images/weekly-draft.png": [
        1344,
        1544
    ],
    "docs/images/weekly-view.png": [
        1344,
        860
    ]
}))
  assert.ok(readme.size && images('docs/CONFIG.md').size)
  assert.deepEqual(used,new Set(expected.keys()))
  assert.deepEqual(new Set([...shipped].filter(p=>p.endsWith('.png'))),used)
  for(const [path,dimensions] of expected){
    const png=readFileSync(join(__dirname,'..',path))
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
    assert.equal(png.subarray(-8,-4).toString(),'IEND')
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],dimensions)
  }
})

test('schedule permission pictures and instructions follow the installed controls',()=>{
  const guide=text('docs/CONFIG.md').split('## Allow schedule edits\n')[1].split('\n## ')[0]
  const ui=text('demo/editor.html')
  const control=(id,tag)=>{
    const label=ui.match(new RegExp('<'+tag+' [^>]*?\\bid="'+id+'"[^>]*>([^<]+)<'))?.[1]
    assert.ok(label,id)
    assert.ok(guide.includes('**'+label+'**'),id)
    return label
  }
  const allow=control('gg-schedule-edits','input')
  const keep=control('gg-schedule-ack','input')
  control('gg-apply','button')
  control('gg-change-save','button')
  const steps=Array.from(guide.matchAll(/!\[([^\]]+)\]\(images\/schedule-([a-z]+)\.png\)/g))
  assert.deepEqual(steps.map(m=>m[2]),['allow','keep','off'])
  assert.ok(steps[0][1].includes(allow))
  assert.ok(steps[1][1].includes(keep))
  assert.ok(steps[2][1].includes(allow))
  assert.match(steps[2][1],/unchecked/)
  assert.match(guide,/Home loses both Start and Stop/)
  assert.match(guide,/verify-an-interrupted-save/)
  const readme=text('README.md')
  assert.match(readme,/docs\/CONFIG\.md#allow-schedule-edits/)
  assert.ok(readme.includes('**Save to timer**'))
})

test('the source preview distinguishes the installed editor from the earlier reader',()=>{
  assert.equal(pkg.galconScheduleEditor,1)
  for(const file of ['README.md','CHANGELOG.md','DEVELOPMENT.md','docs/INSTALL.md','docs/RELEASE.md']){
    const doc=text(file)
    assert.ok(doc.includes(pkg.version),file+' must describe the checked-in version')
    assert.doesNotMatch(doc,/the public source preview|the private editor|install the private package/i)
  }
  const guide=text('README.md')
  assert.match(guide,/Source preview/)
  assert.match(guide,/npm package (?:is|remains) private/)
  assert.match(guide,/0\.3\.0-preview\.5/)
  const names=text('DEVELOPMENT.md').match(/\b(\d+)-file archive\b/g)||[]
  for(const mention of names)assert.equal(parseInt(mention,10),shipped.size)
  for(const module of ['schedule/program_dashboard.py','homebridge-ui/program.js','homebridge-ui/program-child.js']){
    assert.ok(shipped.has(module),module)
  }
})

test('the draft guide includes both linked and unlinked Apply actions',()=>{
  const ui=text('homebridge-ui/public/editor.js')
  const row=text('README.md').split('\n').find(s=>s.startsWith('| Plan a week or a cycle |'))
  assert.ok(row)
  for(const label of ['Apply draft only','Apply to Homebridge']){
    assert.ok(ui.includes("'"+label+"'"),label)
    assert.ok(row.includes('**'+label+'**'),label)
    assert.ok(text('docs/CONFIG.md').includes('**'+label+'**'),label)
  }
  assert.doesNotMatch(row,/Save to timer/)
})

test('saved weather instructions use the installed controls and recovery messages',()=>{
  const guide=text('docs/WEATHER.md').split('## Review the saved plan before sharing weather')[1].split('\n## ')[0]
  const editor=text('homebridge-ui/public/index.html')
  for(const label of ['Review saved plan','Check timer once','Share this rounded area once with Open-Meteo',
                     'Check weather for this match','No fresh match','No area shared']){
    assert.ok(editor.includes(label),label)
    assert.ok(guide.includes('**'+label+'**'),label)
  }
  for(const step of ['review','match','result'])assert.ok(guide.includes('images/saved-weather-'+step+'.png'))
})

test('the saved-plan command is separate from an exported draft and the installed editor',()=>{
  const guide=text('docs/WEATHER.md').split('### Check a saved plan with Plugin Config closed\n')[1].split('\n### ')[0]
  const tool='tools/check-saved-rain.cjs'
  for(const flag of ['--saved-once','--tomorrow-once']){
    const command='node /path/to/node_modules/'+pkg.name+'/'+tool+' '+flag
    assert.ok(guide.includes(command))
    assert.ok(!guide.includes('/path/to/source/'))
  }
  assert.match(guide,/A Cyclic plan must now report a first start today/)
  for(const path of [tool,'tools/saved-rain.cjs','tools/rain-reader.cjs','tools/forecast-client.js','tools/rain-files.json']){
    assert.ok(shipped.has(path),path)
  }
  for(const phrase of ['installed plugin','Status only','Press Return','CHECK ONCE','Control+C','Open-Meteo','network address']){
    assert.ok(guide.includes(phrase),phrase)
  }
  assert.doesNotMatch(guide,/--draft|--save-forecast/)
})

test('the first forecast result distinguishes both timer comparisons from a draft',()=>{
  const guide=text('docs/WEATHER.md').split('## Read the first result')[1].split('\n## ')[0]
  const editor=text('homebridge-ui/public/index.html')
  for(const label of ['Timer matched the saved plan','Timer matched this draft','Draft only',
                     'Check closer to the start','Rain threshold met','Below rain threshold','No pause sent']){
    assert.ok(editor.includes(label),label)
    assert.ok(guide.includes('**'+label+'**'),label)
  }
  assert.ok(guide.includes('images/saved-weather-decision.png'))
})

test('the first saved plan guide distinguishes preview, review and checking the stored result',()=>{
  const guide=text('docs/CONFIG.md').split('## Preview the first saved plan')[1].split('\n## ')[0]
  const editor=text('homebridge-ui/public/index.html')
  for(const label of ['Replace preview','Find alternatives','Preview first saved plan','Check duration only',
                     'Check repeat only','Check start only','Check first saved plan']){
    assert.ok(editor.includes(label),label)
    assert.ok(guide.includes(label),label)
  }
  for(const kind of ['weekly','cyclic'])assert.ok(guide.includes('images/return-'+kind+'.png'))
  assert.ok(guide.includes('A Cyclic save can restart the cycle'))
  assert.ok(guide.includes('20 bytes'))
})

test('the linked timer guide explains which settings change and which stay on the timer',()=>{
  const guide=text('docs/CONFIG.md').split('## Allow schedule edits')[1].split('### Keep permission')[0]
  const editor=text('homebridge-ui/public/index.html')
  for(const label of ['When opened','Proposed','Schedule edits','Manual watering']){
    assert.ok(guide.includes(label),label)
    assert.ok(editor.includes(label),label)
  }
  assert.ok(guide.includes('images/permission-summary.png'))
  assert.ok(guide.includes('Saving a permission leaves the program on the timer unchanged.'))
})

test('interrupted saves explain both possible matches and preserve an uncertain receipt',()=>{
  const guide=text('docs/CONFIG.md').split('## Verify an interrupted save\n')[1].split('\n## ')[0]
  const editor=text('homebridge-ui/public/editor.js')+text('homebridge-ui/public/index.html')
  for(const label of ['Find remembered plans','Verify an interrupted save','Plan before this save',
    'Proposed program','Verify without saving']){
    assert.ok(guide.includes('**'+label+'**'),label)
    assert.ok(editor.includes(label),label)
  }
  assert.match(guide,/nine minutes after the attempt ends/)
  assert.match(guide,/earlier plan.*still in place/)
  assert.match(guide,/Unconfirmed.*Keep the receipt/)
  assert.match(guide,/Never repeat an uncertain save/i)
  for(const name of ['pending','earlier','requested','unconfirmed']){
    assert.ok(guide.includes('images/receipt-'+name+'.png'),name)
  }
  assert.ok(text('README.md').includes('docs/CONFIG.md#which-program-is-on-the-timer'))
})

test('every compatibility result gives its evidence and remaining limitation',()=>{
  const guide=text('docs/RELEASE.md').split('## What has been checked\n')[1]
  const table=guide.trimStart().split('\n\n')[0].split('\n')
  const [titles,separator,...rows]=table
  assert.equal(titles,'| Area | Evidence | Remaining limit |')
  assert.equal(separator,'| --- | --- | --- |')
  assert.ok(rows.length>0)
  for(const row of rows){
    assert.match(row,/^\|[^|]+\|[^|]+\|[^|]+\|$/)
    assert.ok(row.split('|').slice(1,-1).every(cell=>cell.trim()))
  }
})

test('the earlier program reader does not promise a worker limit check',()=>{
  const notes=text('CHANGELOG.md')
  const reader=notes.split('## 0.3.0-preview.5 · Earlier reader')[1].split('\n## ')[0]
  assert.doesNotMatch(reader,/worker to confirm the configured|worker must agree on the maximum/i)
  const checks=text('docs/RELEASE.md').split('## Moving from the program reader')[1].split('\n## ')[0]
  assert.match(checks,/Bluetooth worker must agree on the maximum run time/)
  assert.match(checks,/63d9977.*lacks.*limit check/)
  assert.match(checks,/db6bc68.*added it without changing the version/)
})
