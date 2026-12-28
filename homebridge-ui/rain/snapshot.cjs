'use strict'
const {isProxy}=require('node:util/types')
// Copy only plain records and dense arrays, without invoking caller code.
// Symbols are preserved by identity. Forecast and draft are already strings,
// so even the planner's longest possible list of starts fits this bound.
function snapshotEvidence(input) {
  function requireOK(ok) { if (!ok) throw Error('Invalid evidence') }
  let remaining=256
  function copy(value) {
    requireOK(typeof value!=='function' && !isProxy(value))
    if (value===null || typeof value!=='object') return value
    const array=Array.isArray(value), keys=Reflect.ownKeys(value)
    remaining-=keys.length
    requireOK(remaining>=0 && Object.getPrototypeOf(value)===(array ? Array.prototype : Object.prototype))
    if (array) requireOK(keys.pop()==='length' && keys.length===value.length)
    const result=array ? [] : {}
    for (let i=0;i<keys.length;i++) {
      const key=keys[i], field=Object.getOwnPropertyDescriptor(value,key)
      requireOK(typeof key==='string' && key!=='__proto__' && (!array || key===String(i)) &&
        field.enumerable && Object.hasOwn(field,'value'))
      result[key]=copy(field.value)
    }
    return Object.freeze(result)
  }
  try { return copy(input) } catch { return null }
}

module.exports={snapshotEvidence}
