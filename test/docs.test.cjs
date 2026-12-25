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
    "docs/images/link-timer.png": [
        1344,
        2392
    ],
    "docs/images/linked-weather.png": [
        556,
        525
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
        1282
    ],
    "docs/images/rain-hours.png": [
        1344,
        1184
    ],
    "docs/images/rain-status.png": [
        1232,
        622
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
