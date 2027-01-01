'use strict'

// Homebridge UI X forks this child per editor. No socket listener, HTTP route,
// automatic Bluetooth operation or client-supplied paths. Other hosts keep paste.
async function open(){
  // A failed reader import must reach the same settings-only fallback as
  // a failed UI library import. Some hosts wait for ready before rendering.
  const {reader}=require('./weekly')
  const scheduler=require('./program-child')
  const integrated=scheduler.enabled()
  const options=integrated?{launch:scheduler.launch,inspectSchedule:scheduler.checkSchedule}:undefined
  const extra=integrated?['/capture-program','/recover-program','/catalog-program','/view-catalog','/check-first-plan',
    '/review-change','/save-change','/cancel-change']:[]
  const {HomebridgePluginUiServer}=await import('./vendor/plugin-ui-utils.mjs')
  if(!process.connected)return
  class ProgramServer extends HomebridgePluginUiServer {
    constructor(){
      super()
      const programs=reader(this.homebridgeConfigPath,options)
      this.retireProgram=programs.retireProgram
      if(integrated){
        const {rainSetup}=require('./rain/session.cjs')
        const {savedAdvice}=require('./rain/advice.cjs')
        this.history=rainSetup(this.homebridgeConfigPath)
        this.advice=savedAdvice(this.homebridgeConfigPath,undefined,this.history.remember)
        process.prependOnceListener('disconnect',()=>this.advice.close())
        this.onRequest('/rain-advice',input=>this.advice.run(input))
        process.prependOnceListener('disconnect',()=>this.history.close())
        this.onRequest('/rain-history',input=>this.history.run(input))
      }
      this.inFlight=0
      process.prependOnceListener('disconnect',()=>programs.close())
      this.onRequest('/weekly',payload=>programs.read(payload))
      this.onRequest('/confirm-weekly',payload=>programs.confirmWeekly(payload))
      this.onRequest('/cycle-days',payload=>programs.cycleDays(payload))
      this.onRequest('/weekly-status',payload=>programs.weeklyStatus(payload))
      this.onRequest('/cycle-days-status',payload=>programs.cycleDaysStatus(payload))
      this.onRequest('/program-status',payload=>programs.programStatus(payload))
      this.onRequest('/view-program',payload=>programs.viewProgram(payload))
      this.onRequest('/confirm-program',payload=>programs.confirmProgram(payload))
      if(integrated){
        this.onRequest('/catalog-program',payload=>programs.catalogProgram(payload))
        this.onRequest('/view-catalog',payload=>programs.viewCatalog(payload))
        this.onRequest('/check-first-plan',payload=>programs.checkFirstPlan(payload))
        this.onRequest('/capture-program',payload=>programs.captureProgram(payload))
        this.onRequest('/recover-program',payload=>programs.recoverProgram(payload))
        this.onRequest('/review-change',payload=>programs.reviewChange(payload))
        this.onRequest('/save-change',payload=>programs.saveChange(payload))
        this.onRequest('/cancel-change',payload=>programs.cancelChange(payload))
      }
      this.onRequest('/time-idle',payload=>programs.timeIdle(payload))
      this.onRequest('/countdown',payload=>programs.countdown(payload))
      this.onRequest('/view-countdown',payload=>programs.viewCountdown(payload))
      this.onRequest('/rain-status',payload=>programs.rainStatus(payload))
      this.onRequest('/view-rain',payload=>programs.viewRain(payload))
      this.onRequest('/check-schedule',payload=>programs.checkSchedule(payload))
      this.onRequest('/check-host',payload=>programs.checkHost(payload))
      this.onRequest('/check-bluez',payload=>programs.checkBluez(payload))
      this.onRequest('/link-timer',payload=>programs.linkTimer(payload))
      this.onRequest('/confirm-link',payload=>programs.confirmLink(payload))
      this.ready()
    }
    // Never echo caller-defined paths into the host log. Permit only the
    // settings actions above with a plain host request ID.
    async processRequest(request){
      // A rejected request never reaches the reader's usual invalidation.
      const inspect=request.path==='/rain-history'&&this.history
      const advice=request.path==='/rain-advice'&&this.advice
      if(!inspect)this.history?.cancel()
      if(!advice)this.advice?.cancel()
      if(typeof request.requestId!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(request.requestId)){
        this.history?.cancel()
        this.advice?.cancel()
        return this.retireProgram()
      }
      if(inspect||advice){
        if(this.inFlight||!request.body){
          this.history.cancel()
          this.advice.cancel()
          return this.sendResponse(request,{state:'blocked'})
        }
        this.retireProgram()
        return super.processRequest(request)
      }
      if(!['/weekly','/confirm-weekly','/cycle-days','/weekly-status','/cycle-days-status',
        '/program-status','/view-program','/confirm-program','/check-schedule','/check-host','/check-bluez','/link-timer','/confirm-link','/time-idle','/countdown',
        '/view-countdown','/rain-status','/view-rain',...extra].includes(request.path)){
        this.retireProgram()
        return this.sendResponse(request,{state:'unsupported'},false)
      }
      // The vendor handler otherwise substitutes {} for a missing or null body.
      if(['/check-host','/check-bluez','/confirm-link','/cancel-change'].includes(request.path) && request.body==null){
        this.retireProgram()
        return this.sendResponse(request,{state:request.path==='/cancel-change'?'blocked':'configuration'})
      }
      this.inFlight++
      try{return await super.processRequest(request)}finally{this.inFlight--}
    }
  }
  new ProgramServer()
}
if(require.main===module && process.send){
  // Keep the other settings available if the server module cannot load.
  open().catch(()=>{
    if(process.connected)process.send({action:'ready',payload:{server:false}})
  })
}
