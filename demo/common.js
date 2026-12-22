'use strict'
const $=id=>nodes.getElementById(id)
const draw=(d,other='')=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="'+d+'"/>'+other+'</svg>'
const icon={
 next:draw('M4 12h16m-6-6 6 6-6 6'),
 box:draw('m3 9 3-4h12l3 4v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18m-14 4h.1m3 0h.1M16 14h1'),
 bridge:draw('M3 19V9l9-6 9 6v10M1 20h22M6 19v-7h12v7M9 19v-3h6v3'),
 bt:draw('m6 6 12 12-6 4V2l6 4L6 18'),
 info:draw('M12 11v5M12 7.5v.1','<circle cx="12" cy="12" r="9.3"/>'),
 check:draw('m7.5 12 3 3 6-6','<circle cx="12" cy="12" r="9.5"/>'),
 timer:draw('M9 2h6v4H9zm0 16h6v4H9zM9 12h6M12 9v6','<rect x="4" y="6" width="16" height="12" rx="4"/>')
}
const toText=value=>{const v=document.createElement('span');v.textContent=value;return v.innerHTML}
const allMinutes=Array.from({length:180},(_,i)=>i+1)
const minutesLabel=m=>m<60?m+' min':Math.floor(m/60)+' h'+(m%60?' '+m%60+' min':'')
const clock=s=>(s>=3600?Math.floor(s/3600)+':':'')+String(Math.floor(s/60)%60).padStart(2,'0')+':'+String(s%60).padStart(2,'0')
function screenTime(t){
  $('lcd').setAttribute('font-size',t.length>5?'15':'23')
  $('lcd').textContent=t
}
