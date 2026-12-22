// The host sees draft encoding, loading and pending file reads. No Bluetooth or configuration API.
;(()=>{
  'use strict'
  const mount=document.getElementById('gg-planner')
  const nodes=mount.attachShadow({mode:'open'})
  nodes.innerHTML='<style>'+__CSS__+'</style>'+
    '<div class="planner"><span id="intro" hidden></span><div id="page"></div>'+
    '<span id="steps" hidden></span><select id="scenario" hidden></select><svg hidden width="0" height="0"><text id="lcd"></text></svg></div>'
  const duration=60
  let renderTimer
  function showStep(){}
  function clearTimer(){clearInterval(renderTimer)}
  const Plan=(()=>{const module={exports:{}}
__PLANNER__
    return module.exports})()
  const Rain=(()=>{const module={exports:{}}
__RAIN__
    return module.exports})()
__COMMON__
__DRAFT__
__DRAFT_UI__
__PAUSE_UI__
__AREA_UI__
__WEEKLY_UI__
  mount.gardenPlanner=weekly({source:'editor'})
})()
