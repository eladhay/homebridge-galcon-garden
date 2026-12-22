'use strict'

// Chrome integration tests use a fresh browser, no saved profile and no
// virtual-time cutoff. Native File.text() can outlive a virtual clock budget.
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const {pathToFileURL}=require('node:url')
const {chromium}=require('playwright-core')

module.exports=async function render({html,width,height,tmp,png}){
  const source=readFileSync(html,'utf8')
  assert.ok(source.includes("default-src 'none'")&&source.includes("connect-src 'none'"))
  const browser=await chromium.launch({
    ...(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'}),
    // Match the packed dashboard launch allowance on cold CI runners.
    // Navigation and page completion keep their own 10-second deadlines.
    headless:true,chromiumSandbox:true,timeout:30000,
    args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND'],
    env:{HOME:tmp,TMPDIR:tmp,TZ:'UTC',LANG:'en_US.UTF-8',PATH:process.env.PATH}
  })
  try{
    const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:png?2:1,
      offline:true,serviceWorkers:'block',acceptDownloads:false,timezoneId:'UTC'})
    try{
      const page=await context.newPage()
      const errors=[]
      page.on('crash',()=>errors.push('renderer crashed'))
      page.on('pageerror',()=>errors.push('page script error'))
      page.on('request',request=>{
        if(/^https?:/i.test(request.url()))errors.push('unexpected network request')
      })
      await page.goto(pathToFileURL(html).href,{timeout:10000})
      const status=()=>page.evaluate(()=>document.body.cloneNode(false).outerHTML)
      try{
        await page.waitForFunction(shot=>{
          const d=document.body?.dataset
          return d&&(d.error||(shot?d.bounds:d.step==='passed'))
        },!!png,{timeout:10000,polling:40})
      }catch(error){
        if(error.name!=='TimeoutError')throw error
        throw Error('Preview failed to finish at '+await status(),{cause:error})
      }
      assert.equal(await page.evaluate(()=>[innerWidth,innerHeight].join('x')),width+'x'+height)
      if(png)await page.screenshot({path:png,timeout:10000})
      const body=await status()
      assert.deepEqual(errors,[],body+' '+errors.join(', '))
      return body
    }finally{await context.close()}
  }finally{await browser.close()}
}
