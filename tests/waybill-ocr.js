// Unit tests for Nordic Energy combination waybill / bill of lading autofill (FleetOcr.parse).
// NODE_PATH=/workspace/sync-tools/node_modules node tests/waybill-ocr.js
const path = require('path');
const O = require(path.join(__dirname, '..', 'js', 'ocr.js'));
let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const val = (f, k) => f[k] && f[k].value;

const CLEAN = `NORDIC ENERGY CANADA CORP
153516
COMBINATION WAYBILL and BILL OF LADING
District Name
Truck No. C866    Trailer No. T06    Date Nov 8 2026
Driver Chad Gross          Contact Name & Number Matt Hollingshaven
RECEIVED FROM ARC          LSD 6-8-62-3W6
PRODUCT                         QTY. M3
UN 1230 Methanol
Non Regulated Product   non BW water    28
DELIVERED TO ARC
Signature
8-11-63-3W6
Odom.Start
Misc
Total Hrs. 6     Rate
TASK/DESCRIPTION OF WORK Pretrip, travel, supply tanker to haul water to dispose
Hazards
24 HR CONTACT NUMBER: 780-831-4418`;

const ctx = {
  customers: ['ARC Resources Ltd', 'Kelt Exploration Ltd', 'Whitecap Resources Inc'],
  products: ['Produced water', 'Fresh water', 'Crude oil'],
  today: new Date('2026-12-03T12:00:00')
};

const clean = O.parse(CLEAN, ctx).fields;
ok(val(clean, 'ticket_number') === '153516', 'clean waybill: ticket # 153516 (got ' + val(clean, 'ticket_number') + ')');
ok(val(clean, 'ticket_date') === '2026-11-08', 'clean waybill: date Nov 8 2026 (got ' + val(clean, 'ticket_date') + ')');
ok(val(clean, 'truck') === 'C866', 'clean waybill: truck C866 (got ' + val(clean, 'truck') + ')');
ok(val(clean, 'trailer') === 'T06', 'clean waybill: trailer T06 (got ' + val(clean, 'trailer') + ')');
ok(val(clean, 'driver') === 'Chad Gross', 'clean waybill: driver Chad Gross (got ' + val(clean, 'driver') + ')');
ok(val(clean, 'customer') === 'ARC Resources Ltd', 'clean waybill: Received From ARC matches ARC Resources Ltd (got ' + val(clean, 'customer') + ')');
ok(val(clean, 'from_location') === '06-08-062-03W6', 'clean waybill: from LSD 6-8-62-3W6 pads to 06-08-062-03W6 (got ' + val(clean, 'from_location') + ')');
ok(val(clean, 'to_location') === '08-11-063-03W6', 'clean waybill: to LSD 8-11-63-3W6 pads to 08-11-063-03W6 (got ' + val(clean, 'to_location') + ')');
ok(val(clean, 'product') === 'non BW water', 'clean waybill: product is the handwritten non BW water, not invented Produced water (got ' + val(clean, 'product') + ')');
ok(val(clean, 'volume_m3') === 28, 'clean waybill: qty 28 m³ (got ' + val(clean, 'volume_m3') + ')');
ok(!val(clean, 'hours'), 'clean waybill: Total Hrs is left blank (handwritten hours are not auto-filled; got ' + val(clean, 'hours') + ')');
ok(!val(clean, 'wait_hours'), 'clean waybill without a Wait Time field leaves wait hours blank (got ' + val(clean, 'wait_hours') + ')');
ok(!val(clean, 'chain_ups'), 'clean waybill without a Chain-ups field leaves chain-ups blank (got ' + val(clean, 'chain_ups') + ')');
ok(/pretrip/i.test(val(clean, 'notes') || '') && /haul water/i.test(val(clean, 'notes') || ''), 'clean waybill: notes from task/description (got ' + val(clean, 'notes') + ')');
ok(val(clean, 'to_location') !== 'ARC' && val(clean, 'from_location') !== 'ARC', 'clean waybill: from/to are LSDs, not the company name ARC');

const withWait = O.parse(CLEAN + `
Wait Time 1.5
Chain Ups 2
`, ctx).fields;
ok(val(withWait, 'wait_hours') === 1.5, 'waybill with Wait Time 1.5 fills wait hours (got ' + val(withWait, 'wait_hours') + ')');
ok(val(withWait, 'chain_ups') === 2, 'waybill with Chain Ups 2 fills chain-ups (got ' + val(withWait, 'chain_ups') + ')');

const waitMins = O.parse(CLEAN + '\nWait Time 45 min\n', ctx).fields;
ok(val(waitMins, 'wait_hours') === 0.75, 'Wait Time 45 min is stored as 0.75 hours (got ' + val(waitMins, 'wait_hours') + ')');

const noCard = O.parse(CLEAN, { customers: [], today: ctx.today }).fields;
ok(val(noCard, 'customer') === 'ARC', 'with no known customers, Received From stays ARC and is not guessed');

const messy = O.parse(`MY EEE ENERGY CANADA CORP 153516
Dispatch: 780-831-4418 * Office: 780-539-4090 OMBINATION WAYBILL
and BILL OF LADING
District Napn TUCK 15 Trailer No. FU Date hw 2026
Driver eth HAE Contact Name
RECEIVEDEROM Ak  isp..b>2.2 $223 UC
QO & AO O NonRegulated Product - yor Py Wate 2 28
DELIVERED TO 1 3 WERE
Total Hrs. {ie Rate
TASK/DESCRIPTION OF WORK Pttil Free! ba POONA LEMELELE
24 HR CONTACT NUMBER: 780-831-4418`, ctx).fields;
ok(val(messy, 'ticket_number') === '153516', 'messy OCR of the sample still finds ticket # 153516 (got ' + val(messy, 'ticket_number') + ')');
ok(val(messy, 'volume_m3') === 28, 'messy OCR of the sample still finds qty 28 (got ' + val(messy, 'volume_m3') + ')');
ok(!val(messy, 'hours'), 'messy OCR does not guess Total Hrs when the digit is unreadable (got ' + val(messy, 'hours') + ')');
ok(!val(messy, 'from_location') && !val(messy, 'to_location'), 'messy OCR does not invent LSDs when they cannot be read');
ok(!val(messy, 'ticket_date'), 'messy OCR does not invent Nov 8 when the month is unreadable');
ok(!val(messy, 'notes') || !/POONA|LEMELELE/i.test(val(messy, 'notes')), 'messy OCR does not save unreadable task handwriting as notes');

const appOcr = O.parse(`oN YW oN ei       Q AB Physical Address:                                                    \\
a a a   #84 - 721071 RR 53, Coun!   Grande
MIN EVEREY CANADA CORE oavvg paar” =" "7 22               153516
lox   3  irmont
Dispatch: 780-831-4418 « Office: 780-539-4090                           pati or ENG
DiStrict Name o.oo: MITUCK vo (860  weer. Trailer No. Tob, rvvvieer Dat®    ne 8  i 20726.
Driver  ed. Crys).    J —   Contact Name & Number "8.7/7. [LCL ZG OMTEY
AECENEL FROM cull          — Riso £28. (2% 174
g Ze g g PRODUCT        AFE STAMP/P.O.
QO O O UN1230 Methanol Class 3 (6.1) PG. I                   lL
OQ 0 Q O UN1267 Petroleum Crude Oi), Class 3,PG. 011M
0 & QO NonReguiated Product AO" I IWEWS Oa    — 28]
DELIVERED TO RW. Le -   —           &-11- Biindd WE
OFF HIGHWAY KM orien      »         Total Hrs. 4.    Rate   pp eesevesmsennrnmeceess AMOUNT coco
24 HR CONTACT NUMBER: 780-831-4418
White - Head Office Canary - Compressor   Pink - Book Gold - Disposal / Supervisor`, ctx).fields;
ok(val(appOcr, 'ticket_number') === '153516', 'app Tesseract.js of the sample fills ticket # 153516 (got ' + val(appOcr, 'ticket_number') + ')');
ok(val(appOcr, 'volume_m3') === 28, 'app Tesseract.js of the sample fills qty 28 (got ' + val(appOcr, 'volume_m3') + ')');
ok(!val(appOcr, 'hours'), 'app Tesseract.js does not keep the misread Total Hrs. 4 (got ' + val(appOcr, 'hours') + ')');
ok(!val(appOcr, 'from_location') && !val(appOcr, 'to_location'), 'app Tesseract.js does not keep garbled FROM/TO as locations (got ' + val(appOcr, 'from_location') + ' / ' + val(appOcr, 'to_location') + ')');
ok(!val(appOcr, 'product') || !/methanol/i.test(String(val(appOcr, 'product'))), 'app Tesseract.js does not take the unchecked Methanol row as the product (got ' + val(appOcr, 'product') + ')');
ok(!val(appOcr, 'customer') || /ARC/i.test(String(val(appOcr, 'customer'))), 'app Tesseract.js does not keep "cull" as the customer (got ' + val(appOcr, 'customer') + ')');
ok(!val(appOcr, 'ticket_date'), 'app Tesseract.js does not invent a date from "ne 8  i 20726" (got ' + val(appOcr, 'ticket_date') + ')');
ok(!val(appOcr, 'wait_hours'), 'app Tesseract.js leaves wait hours blank when the sample has no Wait Time field (got ' + val(appOcr, 'wait_hours') + ')');
ok(!val(appOcr, 'chain_ups'), 'app Tesseract.js does not treat the Hazards "Chains" checkbox as chain-ups (got ' + val(appOcr, 'chain_ups') + ')');

const printed = O.parse(`LOAD TICKET
Ticket #: 483921
Date: 2026-11-28
Customer: Whitecap Resources Inc
From: 12-34-056-07W5
To: 5-9
Product: Produced water
Volume: 30.5 m3
Hours: 4.5
Wait: 0.5
Chain-ups: 1
Axles: 8`, { customers: ['Whitecap Resources Inc'], products: ['Produced water'], today: new Date('2026-12-01') }).fields;
ok(val(printed, 'ticket_number') === '483921' && val(printed, 'customer') === 'Whitecap Resources Inc' && val(printed, 'volume_m3') === 30.5 && val(printed, 'wait_hours') === 0.5 && val(printed, 'chain_ups') === 1, 'a regular printed ticket still parses the same way, including wait 0.5 and chain-ups 1 (waybill parser does not steal it)');

console.log('\nALL ' + passed + ' WAYBILL OCR CHECKS PASSED');
