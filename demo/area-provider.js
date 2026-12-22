// An opaque sandbox receives two rounded numbers and two local clock
// samples. The parent never supplies a URL, start time or request body.
'use strict'
const provider=(()=>{
  const module={exports:{}}
__PROVIDER__
  return module.exports
})()
window.addEventListener('message',async event=>{
  if(event.source!==parent||event.ports.length!==1)return
  const port=event.ports[0]
  try{
    const {coords:area,wall,mono}=event.data
    if(!Array.isArray(area)||area.length!==2||
        !area.every(n=>Number.isFinite(n)&&n===Number(n.toFixed(1))))throw Error('area')
    const request=provider.forecastUrl({latitude:area[0],longitude:area[1],consent:true},true)
    // A suspended tab can queue delivery beyond the click's deadline.
    // Both clocks are local. Neither value is included in the URL.
    const data=await provider.download(request,(url,options)=>{
      const age=Date.now()-wall,elapsed=performance.timeOrigin+performance.now()-mono
      if(!Number.isSafeInteger(wall)||!Number.isFinite(mono)||
          !(age>=0&&age<1000&&elapsed>=-1&&elapsed<1000))throw Error('expired')
      return window.fetch(url,options)
    })
    // Discard grid coordinates and ancillary provider fields here. The parent
    // validates units, completeness and ranges before showing any numbers.
    const {utc_offset_seconds,hourly_units,hourly}=data,units={},values={}
    for(const key of ['time','rain','showers','precipitation_probability']){
      units[key]=hourly_units[key]
      values[key]=hourly[key]
    }
    port.postMessage({utc_offset_seconds,hourly_units:units,hourly:values})
  }catch{port.postMessage(null)}
  finally{port.close()}
},{once:true})
