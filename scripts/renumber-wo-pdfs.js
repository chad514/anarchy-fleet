#!/usr/bin/env node
// Regenerate work order PDFs after fleet_69 renumbering.
//
// LOCAL / THROWAWAY DATABASES ONLY. Never run this against the live Supabase
// project tzwmnqymsfveqyjsnblm. Dry-run is the default; pass --apply to write
// files under FAKE_STORAGE_DIR. This script does not talk to live storage.
//
// After the migration, completed work orders keep path references such as
// logs/<log id>/invoice-WO-0072.pdf or invoice-FG-0001.pdf. This script writes
// a new PDF with the current number, updates work_orders.file_paths and
// maintenance_logs.file_paths, and leaves the old invoice file unreferenced.
//
//   node scripts/renumber-wo-pdfs.js
//   node scripts/renumber-wo-pdfs.js --apply
//
// Env: PGURL (default local test Postgres), FAKE_STORAGE_DIR (default /tmp/fake-storage)
'use strict';
const fs = require('fs'), path = require('path');
const { Client } = require('pg');

const LIVE_REF = 'tzwmnqymsfveqyjsnblm';
const APPLY = process.argv.indexOf('--apply') >= 0;
const PGURL = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
const STORE = process.env.FAKE_STORAGE_DIR || '/tmp/fake-storage';

function refuseLive() {
  const blob = [PGURL, process.env.SUPABASE_URL, process.env.DATABASE_URL, process.env.API_URL].filter(Boolean).join(' ');
  if (blob.indexOf(LIVE_REF) >= 0) {
    console.error('Refusing to run: this looks like the live Supabase project. Use a local throwaway database only.');
    process.exit(2);
  }
  if (!/localhost|127\.0\.0\.1|host=\/tmp|host=\/var\/run/.test(PGURL) && process.env.ALLOW_BACKFILL_REMOTE !== '1') {
    console.error('Refusing to run: PGURL is not a local database. This regeneration is for local / throwaway Postgres only.');
    process.exit(2);
  }
}

function woNo(w) {
  return w.wo_number != null ? ((w.wo_prefix || 'WO') + '-' + String(w.wo_number).padStart(4, '0')) : 'Work order';
}
function isWoPdf(p) { return /\/invoice-(?:WO|FG)-[^/]*\.pdf$/i.test(p); }

(async () => {
  refuseLive();
  // Reuse the local PDF builder from the backfill script by spawning its make path:
  // load the same helpers by requiring a tiny shared copy inline via child process is
  // heavier than duplicating the refuse check. Generate with pdf-lib here.
  const PDFLib = require('../js/vendor/pdf-lib.min.js');
  const ROOT = path.resolve(__dirname, '..');
  const GST = 0.05;
  function isInHouse(shop) { return /^in-house \(our crew\)/i.test(String(shop || '').trim()); }
  function ihName(shop) { var m = String(shop || '').trim().match(/^in-house \(our crew\)\s*(?:[-–—:]\s*)?(.*)$/i); return m ? m[1].trim() : ''; }
  function isoDate(d) {
    if (!d) return '';
    if (d instanceof Date && !isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    return String(d).slice(0, 10);
  }
  function money(n) { return n == null || n === '' ? '—' : Number(n).toLocaleString('en-CA', { style: 'currency', currency: 'CAD' }); }
  function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function nz(v) { return v == null || v === '' ? null : Number(v); }
  function pdfText(x) {
    return String(x == null ? '' : x).replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u00d7/g, 'x').replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '');
  }
  function lineAmt(l, rate) { return r2((nz(l.qty) || 0) * (nz(l.price) || 0) + (nz(l.hours) || 0) * (nz(rate) || 0)); }
  function sums(lines, rate, gst) {
    var parts = 0, hours = 0;
    (lines || []).forEach(function (l) { parts += (nz(l.qty) || 0) * (nz(l.price) || 0); hours += nz(l.hours) || 0; });
    parts = r2(parts); var labour = r2(hours * (nz(rate) || 0)), sub = r2(parts + labour), g = r2(sub * (gst == null ? GST : Number(gst)));
    return { parts: parts, labour: labour, hours: Math.round(hours * 100) / 100, sub: sub, gst: g, total: r2(sub + g) };
  }

  async function makePdf(w, unit, cost, settings, defects, schedules, attached) {
    const doc = await PDFLib.PDFDocument.create();
    const co = (settings && settings.company_name) || 'Anarchy Logistics Ltd';
    doc.setTitle(pdfText(woNo(w) + ' work order - ' + (unit.unit_number || '')));
    doc.setAuthor(pdfText(co)); doc.setCreator('Anarchy Fleet'); doc.setProducer('Anarchy Fleet (pdf-lib)');
    const F = await doc.embedFont(PDFLib.StandardFonts.Helvetica), B = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
    let logo = null;
    try {
      const logoPath = path.join(ROOT, 'img', 'logo.jpg');
      if ((!settings.logo || settings.logo === '') && fs.existsSync(logoPath)) logo = await doc.embedJpg(fs.readFileSync(logoPath));
      else if (settings.logo && /^data:image\/jpeg/i.test(settings.logo)) logo = await doc.embedJpg(Buffer.from(settings.logo.split(',')[1], 'base64'));
      else if (settings.logo && /^data:image\/png/i.test(settings.logo)) logo = await doc.embedPng(Buffer.from(settings.logo.split(',')[1], 'base64'));
    } catch (e) { logo = null; }
    const ink = PDFLib.rgb(0.07, 0.09, 0.13), mute = PDFLib.rgb(0.40, 0.44, 0.50), rule = PDFLib.rgb(0.82, 0.85, 0.89), acc = PDFLib.rgb(0.10, 0.27, 0.55), band = PDFLib.rgb(0.94, 0.95, 0.97);
    const W = 612, H = 792, M = 46; let page, y;
    const T = (x, xx, yy, o) => { o = o || {}; page.drawText(pdfText(x), { x: xx, y: yy, size: o.size || 9.5, font: o.bold ? B : F, color: o.color || ink }); };
    const TR = (x, xr, yy, o) => { o = o || {}; const f = o.bold ? B : F, sz = o.size || 9.5, s2 = pdfText(x); page.drawText(s2, { x: xr - f.widthOfTextAtSize(s2, sz), y: yy, size: sz, font: f, color: o.color || ink }); };
    const HR = (yy, col) => { page.drawLine({ start: { x: M, y: yy }, end: { x: W - M, y: yy }, thickness: 0.7, color: col || rule }); };
    const wrap = (x, f, sz, maxW) => {
      const out = []; let cur = '';
      pdfText(x).split(/\s+/).filter(Boolean).forEach(wd => { const t2 = cur ? cur + ' ' + wd : wd; if (f.widthOfTextAtSize(t2, sz) > maxW && cur) { out.push(cur); cur = wd; } else cur = t2; });
      if (cur) out.push(cur); return out.length ? out : [''];
    };
    const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
    const footer = () => { doc.getPages().forEach((pg, i, all) => { page = pg; T(co + ' - ' + woNo(w) + ' - work order (repairs & maintenance, unit ' + (unit.unit_number || '') + ')', M, 26, { size: 7.5, color: mute }); TR('Page ' + (i + 1) + ' of ' + all.length, W - M, 26, { size: 7.5, color: mute }); }); };

    const lm = {}; ((cost && cost.lines) || []).forEach(l => { lm[l.key] = l; });
    const items = [];
    (w.defect_ids || []).forEach(i => { const d = defects[i]; items.push({ key: 'd:' + i, kind: 'Repair', label: d ? d.item_label : '(defect)' }); });
    (w.schedule_ids || []).forEach(i => { const sc = schedules[i]; items.push({ key: 's:' + i, kind: 'Service', label: sc ? sc.name : '(service)' }); });
    (w.other_items || []).forEach(t => { items.push({ key: 'o:' + t, kind: '', label: t }); });
    const lines = items.map(it => { const l = lm[it.key] || {}; return { label: it.label, kind: it.kind, part: l.part, qty: nz(l.qty), price: nz(l.price), hours: nz(l.hours) }; })
      .concat(((cost && cost.lines) || []).filter(l => l && /^p:\d+$/.test(String(l.key || ''))).map(l => ({ label: l.part || l.label || 'Part', kind: 'Part', part: null, qty: nz(l.qty), price: nz(l.price), hours: null })));
    const rate = cost && cost.shop_rate != null ? Number(cost.shop_rate) : null;
    const t = sums(lines, rate, cost && cost.gst_rate != null ? cost.gst_rate : GST);
    const ih = isInHouse(w.shop);
    const pricedAny = lines.some(l => l.part || l.qty != null || l.price != null || l.hours != null);
    const showMoney = pricedAny;
    const shopFiles = (attached || []).filter(p => p && !isWoPdf(p));

    newPage();
    let lx = M;
    if (logo) { const sc = Math.min(62 / logo.height, 150 / logo.width); page.drawImage(logo, { x: M, y: y - logo.height * sc, width: logo.width * sc, height: logo.height * sc }); lx = M + logo.width * sc + 14; }
    T(co, lx, y - 22, { bold: 1, size: 15 });
    const info = [];
    String((settings && settings.company_address) || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean).forEach(x => info.push(x));
    if (settings && settings.gst_number && String(settings.gst_number).trim()) info.push('GST #: ' + String(settings.gst_number).trim());
    if (!info.length) T('Repairs & maintenance', lx, y - 37, { color: mute });
    else { info.forEach((x, k) => T(x, lx, y - 36 - k * 11, { size: 8.5, color: mute })); y -= 11 * (info.length - 1); }
    TR('WORK ORDER', W - M, y - 20, { bold: 1, size: 20, color: acc }); TR(woNo(w), W - M, y - 38, { bold: 1, size: 12 });
    TR('Date: ' + (isoDate(w.completed_on) || isoDate(w.opened_on) || ''), W - M, y - 53, { color: mute });
    y -= 76; HR(y, acc); y -= 18;
    const kv = (k, val, x, yy) => { T(k, x, yy, { size: 8, color: mute }); T(val || '-', x + 74, yy, { bold: k === 'Unit' }); };
    const desc = [unit.year, unit.make, unit.model].filter(Boolean).join(' ');
    kv('Unit', (unit.unit_number || '') + (unit.type && unit.type !== 'truck' ? ' (' + unit.type + ')' : ''), M, y); kv('Work order', woNo(w), 320, y); y -= 14;
    kv('Year / make', desc, M, y); kv('Opened', isoDate(w.opened_on) + (w.created_by_name ? ' by ' + w.created_by_name : ''), 320, y); y -= 14;
    kv('VIN', unit.vin, M, y); kv('Completed', isoDate(w.completed_on), 320, y); y -= 14;
    kv('Plate', unit.plate ? [unit.plate, unit.province].filter(Boolean).join(' ') : '', M, y); kv('Done by', ih ? 'In-house (our crew)' + (ihName(w.shop) ? ' - ' + ihName(w.shop) : '') : w.shop, 320, y); y -= 14;
    kv('Odometer', w.odometer != null ? Number(w.odometer).toLocaleString('en-CA') + ' km' : 'not recorded', M, y);
    kv('Engine hours', w.hours != null ? Number(w.hours).toLocaleString('en-CA') + ' h' : 'not recorded', 320, y); y -= 16;
    if (!ih) {
      const shopRef = shopFiles.length ? shopFiles.map(p => String(p).split('/').pop()).join(', ') : 'none attached';
      T('Shop invoice', M, y, { size: 8, color: mute }); wrap(shopRef, F, 9.5, W - M - 120).forEach((ln, k) => T(ln, M + 74, y - k * 12));
      y -= 12 * Math.max(1, wrap(shopRef, F, 9.5, W - M - 120).length) + 10;
    } else y -= 6;
    const cx = { qty: 352, price: 420, hrs: 478, amt: W - M };
    const head = () => { page.drawRectangle({ x: M, y: y - 5, width: W - 2 * M, height: 18, color: band }); T('#', M + 4, y, { bold: 1, size: 8.5 }); T(showMoney ? 'Repair / parts' : 'Repair / work done', M + 22, y, { bold: 1, size: 8.5 }); if (showMoney) { TR('Qty', cx.qty, y, { bold: 1, size: 8.5 }); TR('Price', cx.price, y, { bold: 1, size: 8.5 }); TR('Labour h', cx.hrs, y, { bold: 1, size: 8.5 }); TR('Amount', cx.amt, y, { bold: 1, size: 8.5 }); } y -= 20; };
    head();
    lines.forEach((l, i) => {
      const lab = wrap((l.kind ? l.kind + ': ' : '') + l.label, B, 9.5, 270), pt = l.part ? wrap('Parts: ' + l.part, F, 8.5, 270) : [];
      const need = 14 * lab.length + 11 * pt.length + 8; if (y - need < 150) { newPage(); head(); }
      const priced = l.qty != null || l.price != null || l.hours != null;
      T(String(i + 1), M + 4, y); lab.forEach((ln, k) => T(ln, M + 22, y - k * 13, { bold: 1 }));
      if (showMoney) { if (l.qty != null) TR(String(l.qty), cx.qty, y); if (l.price != null) TR(money(l.price), cx.price, y); if (l.hours != null) TR(String(l.hours), cx.hrs, y); TR(priced ? money(lineAmt(l, rate)) : '-', cx.amt, y, { bold: priced }); }
      y -= 13 * lab.length; pt.forEach(ln => { T(ln, M + 22, y, { size: 8.5, color: mute }); y -= 11; });
      y -= 5; HR(y + 2); y -= 10;
    });
    if (!lines.length) { T('No repair lines.', M + 22, y, { color: mute }); y -= 18; }
    if (showMoney) {
      if (y < 190) newPage();
      y -= 4; const tx = 360, tr = (k, val, big) => { T(k, tx, y, { bold: big, size: big ? 11 : 9.5 }); TR(val, W - M, y, { bold: big, size: big ? 11 : 9.5 }); y -= big ? 18 : 14; };
      tr('Parts', money(t.parts)); tr('Labour' + (t.hours ? ' (' + t.hours + ' h x ' + (rate != null ? money(rate) + '/h' : 'rate not set') + ')' : ''), money(t.labour));
      tr('Subtotal', money(t.sub)); tr('GST ' + Math.round((cost && cost.gst_rate != null ? Number(cost.gst_rate) : GST) * 100) + '%', money(t.gst));
      page.drawLine({ start: { x: tx, y: y + 10 }, end: { x: W - M, y: y + 10 }, thickness: 1, color: ink }); y -= 4; tr('Total (CAD)', money(t.total), true);
    }
    if (w.notes) { y -= 8; if (y < 120) newPage(); T('Notes', M, y, { bold: 1 }); y -= 14; wrap(w.notes, F, 9.5, W - 2 * M).forEach(ln => { if (y < 60) newPage(); T(ln, M, y); y -= 13; }); }
    footer();
    return Buffer.from(await doc.save());
  }

  const db = new Client({ connectionString: PGURL });
  await db.connect();
  const settings = (await db.query("select * from settings where id='company'")).rows[0] || {};
  const units = {}; (await db.query('select * from units')).rows.forEach(u => { units[u.id] = u; });
  const defects = {}; (await db.query('select id, item_label from defects')).rows.forEach(d => { defects[d.id] = d; });
  const schedules = {}; (await db.query('select id, name from maintenance_schedules')).rows.forEach(s => { schedules[s.id] = s; });
  const costs = {}; (await db.query('select * from work_order_costs where deleted is not true')).rows.forEach(c => { costs[c.id] = c; });
  const logs = {}; (await db.query('select * from maintenance_logs where deleted is not true')).rows.forEach(l => { logs[l.id] = l; });
  const wos = (await db.query("select * from work_orders where status='completed' and deleted is not true order by wo_prefix, wo_number")).rows;
  console.log((APPLY ? 'APPLY' : 'DRY-RUN') + ': regenerate ' + wos.length + ' completed work order PDF(s) on ' + PGURL.replace(/:[^:@/]+@/, ':***@'));
  console.log('This script never writes live storage. Old invoice files are left unreferenced.');
  let made = 0, skipped = 0;
  for (const w of wos) {
    let log = w.log_id && logs[w.log_id];
    if (!log) {
      const needle = woNo(w);
      log = Object.keys(logs).map(id => logs[id]).find(l => l.unit_id === w.unit_id && String(l.work_done || '').indexOf(needle) >= 0);
    }
    if (!log) { console.log('SKIP ' + woNo(w) + ': no history entry'); skipped++; continue; }
    const existingLog = log.file_paths || [];
    const existingWo = w.file_paths || [];
    const pdfPath = 'logs/' + log.id + '/invoice-' + woNo(w) + '.pdf';
    const oldPdfs = existingLog.concat(existingWo).filter(p => isWoPdf(p) && p !== pdfPath);
    const attached = [];
    existingLog.concat(existingWo).forEach(p => { if (p && !isWoPdf(p) && attached.indexOf(p) < 0) attached.push(p); });
    console.log((APPLY ? 'WRITE' : 'WOULD') + ' ' + woNo(w) + ' -> ' + pdfPath + (oldPdfs.length ? ' (leave unreferenced: ' + oldPdfs.map(p => p.split('/').pop()).join(', ') + ')' : ''));
    if (!APPLY) { made++; continue; }
    const bytes = await makePdf(w, units[w.unit_id] || {}, costs[w.id] || null, settings, defects, schedules, attached);
    const dest = path.join(STORE, 'safety-files', pdfPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
    try {
      await db.query('insert into storage.objects(bucket_id, name, metadata) values ($1,$2,$3) on conflict (bucket_id, name) do nothing', ['safety-files', pdfPath, { size: bytes.length, mimetype: 'application/pdf' }]);
    } catch (e) {
      console.log('  note: local storage.objects insert skipped (' + e.message + ')');
    }
    const nextLog = existingLog.filter(p => !isWoPdf(p)).concat([pdfPath]);
    const nextWo = existingWo.filter(p => !isWoPdf(p)).concat(existingWo.some(isWoPdf) ? [pdfPath] : []);
    await db.query('update maintenance_logs set file_paths=$1, updated_at=now() where id=$2', [nextLog, log.id]);
    await db.query('update work_orders set file_paths=$1, updated_at=now() where id=$2', [nextWo.length ? nextWo : existingWo.filter(p => !isWoPdf(p)), w.id]);
    log.file_paths = nextLog;
    made++;
  }
  console.log((APPLY ? 'Wrote' : 'Would write') + ' ' + made + ' PDF(s); skipped ' + skipped + '.');
  if (!APPLY) console.log('Re-run with --apply to write local files and link them. Never point this at the live project.');
  await db.end();
})().catch(e => { console.error(e); process.exit(1); });
