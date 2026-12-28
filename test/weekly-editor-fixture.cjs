'use strict'
const {readFileSync}=require('node:fs')
const {runInNewContext}=require('node:vm')
const Plan=require('../demo/planner'), Rain=require('../demo/rain')
const js=file=>readFileSync(require.resolve(file),'utf8')
const planner=['common','../homebridge-ui/rain/draft','draft-ui','pause-ui','weekly-ui'].map(n=>js('../demo/'+n)).join('\n')
const editor=js('../homebridge-ui/public/editor')
const saved={platform:'GalconGarden',name:'Garden',enabled:true,enableControl:false,
  address:Array(6).fill('c2').join(':'),addressType:'public'}
const line='Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min'
const estimate={state:'estimate',line,reviewId:'ab'.repeat(16)}
const settle=()=>new Promise(done=>setImmediate(done))
function deferred(){
  let resolve
  const promise=new Promise(done=>{resolve=done})
  return {promise,resolve}
}

// Drive the two real scripts together, with only local DOM, clock and host doubles.
async function open({integrated=false,blocks=[integrated?{...saved,enableScheduleEdits:true}:saved],scheduleMarker,practice=false,request=true,weather=false,restricted=false,missing,saveGuard=true,pageEvents}={}){
  class Field{
    value=''; checked=false; disabled=false; style={}; options=[]; children=[]; classList={toggle(){}}
    after(child){nodes.set(child.id,child)}
    add(item){this.options.push(item)}
    append(item){this.children.push(item);this.add(item)}
    remove(){this.removed=true}
    replaceChildren(){this.children=[]}
    setAttribute(key,value){this[key]=value}
    set textContent(text){this.innerHTML=text}
    get textContent(){return this.innerHTML}
    querySelector(id){return $(id)}
    querySelectorAll(){return nodes.values()}
    insertAdjacentHTML(where,html){this.inserted=html}
  }
  const nodes=new Map(),fields=new Map()
  function get(map,id){
    if(!map.has(id))map.set(id,Object.assign(new Field(),{id}))
    return map.get(id)
  }
  const $=id=>get(nodes,id),field=id=>get(fields,id)
  for(const [id,value] of Object.entries({planZone:'UTC',planMinutes:'1',planScenario:'good',
    startIn:'0',interval:'3',unit:'days',cycleTime:'07:00',planTime:'07:00',
    chance:'60%',amount:'2 mm',sky:'mixed'}))$(id).value=value
  $('enable0').checked=true
  $('enable1');$('enable2');$('enable3');$('rainOpt')
  field('draftAction').value='keep'
  field('draftAction').options=['keep','store','clear'].map(value=>({value}))
  field('paste').dataset={practice:String(practice)}
  if(scheduleMarker!==undefined||integrated)field('learn').dataset={scheduleEditor:scheduleMarker===undefined?'1':scheduleMarker}
  const root={querySelector:key=>key.slice(4)===missing?null:field(key.slice(4))}
  const document={getElementById:()=>root,createElement:()=>new Field()}
  let at=Date.UTC(2027,0,1),tick=0
  const alarms=new Map()
  const globals={document,performance:{timeOrigin:at,now:()=>tick},Date:class extends Date{static now(){return at}},
    setTimeout(fn,ms){alarms.set(fn,tick+ms);return fn},clearTimeout(fn){alarms.delete(fn)},
    Option:class{
      constructor(text,value){this.text=text;this.value=value}
      get label(){return this.explicitLabel??this.text}
      set label(value){this.explicitLabel=value}
    }}
  if(pageEvents){
    document.addEventListener=(name,fn)=>{
      const earlier=pageEvents[name]
      pageEvents[name]=event=>{earlier?.(event);fn(event)}
    }
    document.defaultView={addEventListener:document.addEventListener}
    globals.MutationObserver=class{
      constructor(callback){this.callback=callback}
      observe(target){document.addEventListener(target.id,this.callback)}
    }
  }
  const weatherSource=weather?js('../demo/area-ui')
    .replace('__RAIN_WINDOW__',js('../demo/rain-window')).replace('__AREA_DOCUMENT__','"fixture"'):''
  const weatherWindow={events:{},addEventListener(k,fn){this.events[k]=fn}}
  class MessageChannel{
    port1={close(){this.closed=true}}
    port2={reply:this.port1}
  }
  const source=weatherSource+'\n'+planner+(restricted?'\nforecastTools=undefined':'')+'\nweekly({source:"editor"})'
  const panel=field('planner').gardenPlanner=runInNewContext(source,{
    ...globals,window:weatherWindow,MessageChannel,nodes:{getElementById:$},duration:60,renderTimer:0,Plan,Rain,
    clearInterval(){},showStep(){},clearTimer(){}})
  const state={blocks:structuredClone(blocks),reads:0,calls:[],writes:0,canSave:true,answer:()=>estimate}
  const host={
    async getPluginConfig(){
      state.reads++
      if(state.pauseConfig)await state.pauseConfig
      return structuredClone(state.blocks)
    },
    async updatePluginConfig(value){
      state.writes++
      if(state.mergeUpdates){
        Object.assign(state.blocks[0],structuredClone(value[0]))
        return structuredClone(state.blocks)
      }
      if(state.echoUpdates)return state.blocks=structuredClone(value)
    },async savePluginConfig(){state.writes++},
    disableSaveButton(){state.canSave=false},enableSaveButton(){state.canSave=true}
  }
  if(!saveGuard){delete host.disableSaveButton;delete host.enableSaveButton}
  state.confirm=()=>({state:'current'})
  if(request)host.request=async(...args)=>{
    state.calls.push(structuredClone(args))
    return args[0]==='/confirm-weekly'?state.confirm():state.answer()
  }
  const window={homebridge:host}
  runInNewContext(editor,{...globals,window})
  await settle()
  return {$,field,host,state,panel,window,weatherWindow,document,read:()=>$('readWeekly').onclick(),
    offered:()=>nodes.has('readWeekly')&&!$('weeklyRead').hidden,
    hasButton:id=>typeof nodes.get(id)?.onclick==='function',
    async advance(ms,sleep=false){
      at+=ms
      if(!sleep){
        tick+=ms
        for(const [fn,due] of [...alarms])if(due<=tick&&alarms.delete(fn))fn()
      }
      await settle()
    }}
}

module.exports={open,saved,line,estimate,settle,deferred}
