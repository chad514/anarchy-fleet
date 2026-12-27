// Unit tests for FleetOcr.parseSafety (safety ticket / wallet-card autofill) and simple PDF text extraction.
// NODE_PATH=/workspace/sync-tools/node_modules node tests/safety-ocr.js
const fs = require('fs');
const path = require('path');
const O = require('../js/ocr.js');
const FIX = path.join(__dirname, 'fixtures/safety-cards');
let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };

const today = new Date('2026-12-02T12:00:00');
const wes = { workerName: 'Wes Worker', today };

function fields(text, ctx) { return O.parseSafety(text, ctx || wes).fields; }
function val(f, k) { return f[k] && f[k].value; }

const h2s = `ENERGY SAFETY CANADA
H2S Alive
Name: Wes Worker
Certificate No. H2S-88421
Issued 14 March 2024
Valid until 14 March 2027
Issued by Energy Safety Canada`;
{
  const f = fields(h2s);
  ok(val(f, 'ticket_type') === 'H2S Alive' && val(f, 'ticket_number') === 'H2S-88421' && val(f, 'issuer') === 'Energy Safety Canada', 'H2S Alive card: type, number, Energy Safety Canada');
  ok(val(f, 'issued_on') === '2024-03-14' && val(f, 'expires_on') === '2027-03-14' && !f.expires_on.flag, 'H2S Alive: Month DD YYYY issue and Valid until expiry, not estimated');
  ok(val(f, 'holder_name') === 'Wes Worker' && !f.holder_name.flag, 'H2S Alive: holder matches the worker, no warning');
}

const tdg = `ENERGY SAFETY CANADA
TDG Transportation of Dangerous Goods
Issued to Wes Worker
Certificate Number TDG-2024-551
Issue date 15/11/2023
Expiry date 15/11/2026
Issued by Energy Safety Canada`;
{
  const f = fields(tdg);
  ok(val(f, 'ticket_type') === 'TDG (Transportation of Dangerous Goods)' && val(f, 'ticket_number') === 'TDG-2024-551', 'TDG card: official type and certificate number');
  ok(val(f, 'issued_on') === '2023-11-15' && val(f, 'expires_on') === '2026-11-15', 'TDG card: DD/MM/YYYY dates (15/11/2023 and 15/11/2026)');
  ok(val(f, 'holder_name') === 'Wes Worker', 'TDG card: Issued to picks up the holder name');
}

const firstAid = `ST. JOHN AMBULANCE
Standard First Aid & CPR
Candidate: Wes Worker
Certificate No. SJA-99210
Issue date November 2, 2024
Issued by St. John Ambulance`;
{
  const f = fields(firstAid);
  ok(val(f, 'ticket_type') === 'Standard First Aid & CPR' && val(f, 'issuer') === 'St. John Ambulance' && val(f, 'ticket_number') === 'SJA-99210', 'First Aid card: type, St. John Ambulance, number');
  ok(val(f, 'issued_on') === '2024-11-02' && val(f, 'expires_on') === '2027-11-02' && f.expires_on.flag === 'estimated', 'First Aid: only issue date found, expiry estimated at 3 years');
  ok(/3 years/.test(f.expires_on.note), 'First Aid estimated note mentions 3 years');
}

const wilderness = `CANADIAN RED CROSS
Wilderness First Aid
Name: Jane Doe
Certificate No. WFA-3301
Issued 01/06/2024
Expires 01/06/2027
Issued by Canadian Red Cross`;
{
  const r = O.parseSafety(wilderness, wes);
  const f = r.fields;
  ok(val(f, 'ticket_type') === 'Other' && val(f, 'title') === 'Wilderness First Aid', 'unknown course becomes Other with the detected course name');
  ok(val(f, 'issuer') === 'Canadian Red Cross' && val(f, 'ticket_number') === 'WFA-3301', 'Wilderness card: Red Cross and certificate number');
  ok(val(f, 'issued_on') === '2024-06-01' && val(f, 'expires_on') === '2027-06-01', 'ambiguous 01/06 dates prefer Canadian DD/MM/YYYY (1 June)');
  ok(val(f, 'holder_name') === 'Jane Doe' && f.holder_name.flag === 'mismatch', 'holder Jane Doe is flagged as a mismatch for Wes Worker');
  ok(r.warnings.some(w => /Jane Doe/.test(w) && /Wes Worker/.test(w)), 'mismatch warning names both people');
}

{
  const pdf = fs.readFileSync(path.join(FIX, 'whmis-wes.pdf'));
  const text = O.pdfTextFromBytes(pdf);
  ok(/WHMIS 2015/.test(text) && /WHM-44109/.test(text) && /12 November 2024/.test(text), 'simple text PDF extracts course, number, and date');
  const f = fields(text);
  ok(val(f, 'ticket_type') === 'WHMIS 2015' && val(f, 'ticket_number') === 'WHM-44109' && val(f, 'issued_on') === '2024-11-12', 'WHMIS PDF: type, number, Month DD YYYY issue date');
  ok(val(f, 'expires_on') === '2027-11-12' && f.expires_on.flag === 'estimated', 'WHMIS: expiry estimated at 3 years when the card has no expiry');
}

ok(val(fields('Common Safety Orientation\nName: Wes Worker'), 'ticket_type') === 'Common Safety Orientation (CSO)', 'CSO matches Common Safety Orientation');
ok(val(fields('Petroleum Safety Training (PST)\nName: Wes Worker'), 'ticket_type') === 'Common Safety Orientation (CSO)', 'PST alias maps to CSO');
ok(val(fields('Hours of Service (HOS)\nCertificate No. HOS-19\nIssued 10/10/2023'), 'ticket_type') === 'Hours of Service (HOS)', 'HOS matches Hours of Service');
ok(val(fields('Comercial Vehicle\nLoad Securement\nName: Wes Worker'), 'ticket_type') === 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Commercial Vehicles typo and Load Securement alias');
ok(val(fields('Confined Space Entry\nIssued 01/02/2024\nEnergy Safety Canada'), 'ticket_type') === 'Confined Space', 'Confined Space matches');
ok(val(fields('Fall Protection\nIssued 01/02/2024'), 'ticket_type') === 'Fall Protection', 'Fall Protection matches');
ok(val(fields('Ground Disturbance Level 2\nIssued 01/02/2024'), 'ticket_type') === 'Ground Disturbance', 'Ground Disturbance matches');
ok(val(fields('Transportation of Dangerous Goods\nName: Wes Worker'), 'ticket_type') === 'TDG (Transportation of Dangerous Goods)', 'full TDG name matches');
ok(val(fields('WHMIS 2015 Certificate\nRed Cross is not the issuer here\nIssued by Energy Safety Canada'), 'issuer') === 'Energy Safety Canada', 'Energy Safety Canada is preferred over a coincidental Red Cross mention when Issued by is present');

{
  const f = fields('H2S Alive\nIssued 14 March 2024');
  ok(val(f, 'expires_on') === '2027-03-14' && f.expires_on.flag === 'estimated', 'H2S Alive with only an issue date gets a 3-year estimated expiry');
}

ok(fs.existsSync(path.join(FIX, 'h2s-alive-wes.png')) && fs.existsSync(path.join(FIX, 'tdg-ddmmyyyy.png')) && fs.existsSync(path.join(FIX, 'first-aid-stjohn.png')) && fs.existsSync(path.join(FIX, 'wilderness-other.png')), 'synthetic card images are present for browser tests');

console.log('\nALL ' + passed + ' SAFETY OCR CHECKS PASSED');
