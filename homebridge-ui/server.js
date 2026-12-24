'use strict'

// Homebridge UI X forks this child per editor. No socket listener, HTTP route,
// automatic Bluetooth operation or client-supplied paths. Other hosts keep paste.
async function open(){
  // A failed reader import must reach the same settings-only fallback as
  // a failed UI library import. Some hosts wait for ready before rendering.
  const {reader}=require('./weekly')
  const {HomebridgePluginUiServer}=await import('./vendor/plugin-ui-utils.mjs')
  if(!process.connected)return
  class ProgramServer extends HomebridgePluginUiServer {
    constructor(){
      super()
      const programs=reader(this.homebridgeConfigPath)
      this.retireProgram=programs.retireProgram
      process.prependOnceListener('disconnect',()=>programs.close())
      this.onRequest('/weekly',payload=>programs.read(payload))
      this.onRequest('/confirm-weekly',payload=>programs.confirmWeekly(payload))
      this.onRequest('/cycle-days',payload=>programs.cycleDays(payload))
      this.onRequest('/weekly-status',payload=>programs.weeklyStatus(payload))
      this.onRequest('/cycle-days-status',payload=>programs.cycleDaysStatus(payload))
      this.onRequest('/program-status',payload=>programs.programStatus(payload))
      this.onRequest('/view-program',payload=>programs.viewProgram(payload))
      this.onRequest('/confirm-program',payload=>programs.confirmProgram(payload))
      this.onRequest('/time-idle',payload=>programs.timeIdle(payload))
      this.onRequest('/countdown',payload=>programs.countdown(payload))
      this.onRequest('/view-countdown',payload=>programs.viewCountdown(payload))
      this.onRequest('/rain-status',payload=>programs.rainStatus(payload))
      this.onRequest('/view-rain',payload=>programs.viewRain(payload))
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
      if(typeof request.requestId!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(request.requestId))return this.retireProgram()
      if(!['/weekly','/confirm-weekly','/cycle-days','/weekly-status','/cycle-days-status',
        '/program-status','/view-program','/confirm-program','/check-host','/check-bluez','/link-timer','/confirm-link',
        '/time-idle','/countdown','/view-countdown','/rain-status','/view-rain'].includes(request.path)){
        this.retireProgram()
        return this.sendResponse(request,{state:'unsupported'},false)
      }
      // The vendor handler otherwise substitutes {} for a missing or null body.
      if(['/check-host','/check-bluez','/confirm-link'].includes(request.path) && request.body==null){
        this.retireProgram()
        return this.sendResponse(request,{state:'configuration'})
      }
      return super.processRequest(request)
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
