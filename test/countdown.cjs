'use strict'
// Exercise real HAP handlers with a deterministic monotonic clock and a synthetic timer.
// No radio, real binding, network listener, files on the host, or valve commands.
const {strict:assert}=require('node:assert')
const {pathToFileURL}=require('node:url')
const {join}=require('node:path')
const {existsSync}=require('node:fs')
const {register}=require('../platform')
async function run(){
  const root=process.env.HOMEBRIDGE_ROOT||'/usr/local/lib/node_modules/homebridge'
  const {HomebridgeAPI}=await import(pathToFileURL(['lib/api.js','dist/api.js'].map(f=>join(root,f)).find(existsSync)))
  const tests=[]
  for(const duration of [60,120,180,240,300,360,3540,3600,3660,7200,10740,10800]){
    const api=new HomebridgeAPI()
    let t=30000,seq=0,end=0,lost=false,Type,a
    const sent=[]
    const io={identity:'isolated-garden-test',ready:true,homeSession:true,localCountdown:true,confirmsManualLimit:()=>true,followManual:false,async warm(){},
      async sample(){
        if(lost)throw Error('link-transient')
        const left=Math.max(0,Math.ceil((end-t)/1000))
        return {verified:true,at:t,sequence:++seq,seconds:left,active:left!==0,mode:left?'manual':'idle'}
      },
      async request(op){sent.push(op.action);end=op.action==='start'?t+op.seconds*1000:0}
    }
    api.on('registerPlatform',(id,T)=>{Type=T})
    api.on('registerPlatformAccessories',devices=>{assert.equal(devices.length,1);a=devices[0]})
    register(api,()=>io,()=>t)
    new Type({error(){throw Error('setup')},warn(){}},{name:'Garden',duration:60,maximumDuration:Math.max(300,duration)})
    api.emit('didFinishLaunching')
    const C=api.hap.Characteristic
    const valve=a.getService(api.hap.Service.Valve)
    const char=n=>valve.getCharacteristic(C[n])
    const get=n=>char(n).handleGetRequest()
    const set=(n,val)=>char(n).handleSetRequest(val)
    const sample=()=>Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(get))
    const emit=[]
    char('RemainingDuration').on('change',e=>{emit.push(e.newValue)})
    assert.deepEqual(await sample(),[0,0,0,0])
    const props=char('RemainingDuration').props
    assert.equal(props.unit,'seconds')
    assert.equal(props.maxValue,10800)
    assert.equal(props.minStep,1)
    assert.ok(props.perms.includes('pr')&&props.perms.includes('ev')&&!props.perms.includes('pw'))
    assert.equal(char('SetDuration').props.maxValue,Math.max(300,duration))
    await set('SetDuration',duration)
    assert.equal(await get('SetDuration'),duration)
    await set('Active',1)
    const observed=[]
    for(const delta of [0,1000,35000,duration*1000-1000]){
      t=30000+delta
      const batch=await sample()
      assert.deepEqual(batch,[1,1,duration-delta/1000,0])
      observed.push(batch[2])
    }
    t+=1000
    assert.deepEqual(await sample(),[0,0,0,0])
    assert.deepEqual(sent,['start'])
    assert.deepEqual(emit.filter((n,i)=>i>0||n!==0),[duration,duration-1,duration-35,1,0])
    await set('Active',1)
    t+=10000
    assert.deepEqual(await sample(),[1,1,duration-10,0])
    await set('Active',0)
    assert.deepEqual(await sample(),[0,0,0,0])
    assert.deepEqual(sent,['start','start','stop'])
    await set('Active',1)
    t+=5500;lost=true
    await assert.rejects(get('RemainingDuration'))
    assert.equal(await get('StatusFault'),1)
    assert.deepEqual(sent,['start','start','stop','start'])
    api.emit('shutdown')
    tests.push({seconds:duration,reads:observed,expiry:0,earlyStop:0,linkLoss:'fault'})
  }
  console.log(JSON.stringify({synthetic:true,tests}))
}
run().catch(e=>{console.error(e);process.exitCode=1})
