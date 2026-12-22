'use strict'
// Shared by the opt-in CLI and standalone rain page. No Homebridge dependency.
const url='https://api.open-meteo.com/v1/forecast'
const credit='Weather data by Open-Meteo • https://open-meteo.com/ • CC BY 4.0 • https://creativecommons.org/licenses/by/4.0/ • Garden computes the rain recommendation.'
function validArea(lat,lon){
  return Number.isFinite(lat)&&Math.abs(lat)<=90&&Number.isFinite(lon)&&Math.abs(lon)<=180
}
function forecastUrl({latitude,longitude,consent}={},scheduled=false){
  if(consent!==true||!validArea(latitude,longitude))throw Error('No approved area')
  const request=new URL(url)
  request.search=new URLSearchParams({
    latitude:latitude.toFixed(1),longitude:longitude.toFixed(1),forecast_days:scheduled?'7':'2',timeformat:'unixtime',
    timezone:'GMT',hourly:'precipitation_probability,rain,showers',precipitation_unit:'mm'
  })
  return request
}
function parseForecast(text){
  const payload=JSON.parse(text)
  // JSON.parse keeps only the last value for a repeated key, including escaped
  // spellings. One colon outside strings must survive for every object member.
  const members=raw=>raw.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length-1
  if(members(text)!==members(JSON.stringify(payload)))throw Error('Repeated forecast field')
  return payload
}

// Model grid centres can differ from the query point. Garden accepts a
// great-circle distance of at most 25 km from the rounded numbers sent.
function nearby(lat,lon,payload){
  const {latitude,longitude}=payload||{}
  if(!validArea(latitude,longitude))return false
  const rad=Math.PI/180
  // Squaring the half-angle sine also handles the ±180° longitude seam.
  const a=Math.sin((latitude-lat)*rad/2)**2+
    Math.cos(lat*rad)*Math.cos(latitude*rad)*Math.sin((longitude-lon)*rad/2)**2
  return 2*6371*Math.asin(Math.sqrt(Math.min(1,a)))<=25
}
async function download(request,get,signal=AbortSignal.timeout(8000)){
  const params=new URL(request).searchParams
  function coordinate(name){
    const values=params.getAll(name)
    return values.length===1&&/^-?\d{1,3}\.\d$/.test(values[0])?Number(values[0]):NaN
  }
  const lat=coordinate('latitude'),lon=coordinate('longitude')
  if(!validArea(lat,lon))throw Error('No approved area')
  const response=await get(request,{signal,redirect:'error',credentials:'omit',
    referrerPolicy:'no-referrer',cache:'no-store',headers:{Accept:'application/json'}})
  if(response.status!==200||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||'')){
    await response.body?.cancel()
    throw Error('provider')
  }
  const stream=response.body.getReader()
  const bytes=new Uint8Array(65536)
  let size=0
  try{
    while(true){
      const {done,value}=await stream.read()
      if(done)break
      if(signal.aborted||value.byteLength>bytes.length-size){
        await stream.cancel()
        throw Error('forecast')
      }
      bytes.set(value,size)
      size+=value.byteLength
    }
  }finally{stream.releaseLock()}
  if(signal.aborted)throw Error('cancelled')
  const payload=parseForecast(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size)))
  if(!nearby(lat,lon,payload))throw Error('forecast')
  return payload
}
module.exports={forecastUrl,download,credit}
