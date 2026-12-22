'use strict'

// Exact host fixtures only. Keep the legacy paired client usable for local
// comparisons. The full legacy server boot has its own stricter Node check.
module.exports = function supports(version, node) {
  if (typeof node !== 'string' || !/^\d+\.\d+\.\d+$/.test(node)) return false
  const [major, minor] = node.split('.').map(Number)
  if (version === '1.8.4') return true
  if (version !== '2.5.1' && version !== '2.6.0') return false
  if (major === 22) return minor >= (version === '2.6.0' ? 20 : 12)
  return major === 24 || major === 26
}
