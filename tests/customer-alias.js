/* Unit test: rateCustKey in js/tickets.js matches short ticket names to the full card. */
'use strict';
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../js/tickets.js'), 'utf8');
const m = src.match(/function rateCustKey\(c\) \{[\s\S]*?\n    \}\n/);
if (!m) throw new Error('could not find rateCustKey in js/tickets.js');
const rateCustKey = new Function('c', m[0] + '\nreturn rateCustKey(c);');
let n = 0, failed = 0;
function ok(cond, msg) {
  n++;
  if (cond) console.log('ok ' + n + ' ' + msg);
  else { failed++; console.log('FAIL ' + n + ' ' + msg); }
}
const pairs = [
  ['Kelt', 'Kelt Exploration Ltd', 'kelt exploration'],
  ['Whitecap', 'Whitecap Resources Inc', 'whitecap resources'],
  ['Arc', 'ARC Resources Ltd', 'arc resources'],
  ['ARC Resources', 'ARC Resources Ltd', 'arc resources'],
  ['CNRL', 'Canadian Natural Resources Ltd (CNRL)', 'canadian natural resources'],
  ['Advantage', 'Advantage Energy Ltd', 'advantage energy'],
  ['Alta Gas', 'AltaGas Ltd', 'altagas'],
  ['Cenovus', 'Cenovus Energy Inc', 'cenovus energy'],
  ['Ovintiv', 'Ovintiv Canada ULC', 'ovintiv canada'],
  ['Prairie West', 'Prairie West Ventures Ltd', 'prairie west ventures'],
  ['NuVista', 'NuVista Energy Ltd', 'nuvista energy'],
  ['Brenntag', 'Brenntag Canada Inc', 'brenntag canada'],
  ['Pivotal', 'Pivotal Energy Partners', 'pivotal energy partners']
];
for (const [short, full, key] of pairs) {
  ok(rateCustKey(short) === key, 'rateCustKey("' + short + '") is ' + key + ' (got ' + rateCustKey(short) + ')');
  ok(rateCustKey(full) === key, 'rateCustKey("' + full + '") is ' + key + ' (got ' + rateCustKey(full) + ')');
  ok(rateCustKey(short) === rateCustKey(full), 'ticket name ' + short + ' matches card ' + full);
}
ok(rateCustKey('ARC Resources, Ltd.') === 'arc resources', 'rateCustKey strips punctuation and Ltd');
ok(rateCustKey('CSV') === 'csv', 'rateCustKey leaves CSV alone');
ok(rateCustKey('Horizon North') === 'horizon north', 'rateCustKey leaves Horizon North alone');
ok(rateCustKey('Keyera') === 'keyera', 'rateCustKey leaves Keyera alone');
ok(rateCustKey('acme oil') === 'acme oil', 'rateCustKey leaves an unknown name as the trimmed lower-case form');
if (failed) { console.error('FAIL customer-alias: ' + failed + ' of ' + n + ' failed'); process.exit(1); }
console.log('PASS customer-alias: ' + n + ' customer-alias tests passed');
