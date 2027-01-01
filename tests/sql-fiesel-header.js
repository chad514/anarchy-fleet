// SQL / RLS test for fleet_71_lease_wo_header (applied live).
// Reuses lease_company_settings. Adds company_phone (blank by default).
// Members may read branding; drivers still cannot write it or read work_order_costs.
// Membership is not a hard-coded unit id. Safe to run twice.
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };

(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q("truncate public.work_order_costs, public.work_orders, public.lease_company_settings, public.units, public.invites, public.profiles cascade; delete from storage.objects; delete from auth.users");

  const mig = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_71_lease_wo_header.sql'), 'utf8');
  ok(/Applied to the live database/.test(mig) && !/drop table public/i.test(mig) && !/\b(update|insert|delete)\s+storage\.objects\b/i.test(mig), 'fleet_71 notes it is applied live, drops no public table, and does not write storage.objects');
  await q(mig); await q(mig);
  ok(true, 'fleet_71 applies cleanly twice');

  const cols = (await q("select column_name from information_schema.columns where table_schema='public' and table_name='lease_company_settings'")).rows.map(r => r.column_name);
  ok(cols.indexOf('company_phone') >= 0 && cols.indexOf('company_name') >= 0 && cols.indexOf('logo') >= 0 && cols.indexOf('company_address') >= 0 && cols.indexOf('gst_number') >= 0, 'lease_company_settings keeps name, logo, address, GST and gains company_phone');

  const mkUser = async (email, name, id) => (await q("insert into auth.users(" + (id ? 'id, ' : '') + "email, raw_user_meta_data) values (" + (id ? '$3, ' : '') + "$1, jsonb_build_object('full_name', $2::text)) returning id", id ? [email, name, id] : [email, name])).rows[0].id;
  async function as(uid, fn) {
    await q('begin');
    try {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]);
      await q('set local role authenticated');
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const rows = (uid, sql, p) => as(uid, () => q(sql, p)).then(r => r.rows);
  const tryAs = async (uid, sql, params) => { try { const r = await as(uid, () => q(sql, params)); return r.rowCount === 0 ? 'nochange' : false; } catch (e) { return e.code || e.message; } };

  const admin = await mkUser('owner@anarchy.test', 'Example Admin');
  const op = await mkUser('lease@anarchy.test', 'Example Lease Op');
  const dan = await mkUser('driver@anarchy.test', 'Example Driver');
  await q("update public.profiles set role='admin', active=true where id=$1", [admin]);
  await q("update public.profiles set role='employee', active=true, lease_operator=true, lease_admin=true where id=$1", [op]);
  await q("update public.profiles set role='employee', active=true where id=$1", [dan]);

  ok(await tryAs(admin, "insert into public.lease_company_settings (id, company_name) values ($1, 'Example Lease Group')", [op]) === false, 'admin can create a lease branding row with a blank phone');
  const blank = (await q("select company_phone, company_address, gst_number, logo from public.lease_company_settings where id=$1", [op])).rows[0];
  ok(blank.company_phone === '' && blank.company_address === '' && blank.gst_number === '' && blank.logo === '', 'new branding leaves phone, address, GST and logo blank');

  ok((await rows(dan, "select company_name, company_phone from public.lease_company_settings where id=$1", [op]))[0].company_name === 'Example Lease Group', 'a driver can read lease branding for a work order header');
  ok(await tryAs(dan, "update public.lease_company_settings set company_phone='555-0100' where id=$1", [op]) === 'nochange', 'a driver cannot write lease branding');
  ok(await tryAs(op, "update public.lease_company_settings set company_name='Example Lease Group', company_phone='' where id=$1", [op]) === false, 'the lease admin can edit his own branding');
  ok(await tryAs(admin, "update public.lease_company_settings set company_address='', gst_number='' where id=$1", [op]) === false, 'an admin can edit lease branding and leave address and GST blank');

  const leaseUnit = (await q("insert into public.units (unit_number, type, owner_id, report_separately) values ('EX-855','truck',$1,true) returning id", [op])).rows[0].id;
  const sepOnly = (await q("insert into public.units (unit_number, type, report_separately) values ('EX-856','truck',true) returning id")).rows[0].id;
  const anarchy = (await q("insert into public.units (unit_number, type) values ('EX-101','truck') returning id")).rows[0].id;
  ok(!!leaseUnit && !!sepOnly && !!anarchy, 'example units cover owned, report-separately, and Anarchy membership');

  const wo = (await q("insert into public.work_orders (unit_id, opened_on, wo_number, wo_prefix, created_by) values ($1, '2026-12-30', 1, 'FG', $2) returning id", [leaseUnit, admin])).rows[0].id;
  await q("insert into public.work_order_costs (id, parts_cost, labour_cost) values ($1, 10, 20)", [wo]);
  ok((await rows(dan, "select id from public.work_order_costs where id=$1", [wo])).length === 0, 'a driver still cannot read work order costs');
  ok((await rows(admin, "select parts_cost from public.work_order_costs where id=$1", [wo])).length === 1, 'an admin can still read work order costs');

  console.log('ALL ' + passed + ' CHECKS PASSED');
  await db.end();
})().catch(e => { console.error(e); process.exit(1); });
