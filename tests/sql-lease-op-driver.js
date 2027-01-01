// SQL / RLS test for fleet_60_lease_op_driver:
// 1. Lease operator (with lease_admin ON) driving an Anarchy unit gets normal % pay and can submit/edit his own ticket on it,
//    while loads on his own unit get no Anarchy pay.
// 2. Lease op driver (profiles.lease_operator_id = lease op) gets no Anarchy pay, his loads on the lease op's units (or no-truck loads)
//    are visible to the lease op's admin side, he sees only his own tickets, and he cannot change his own lease_operator_id.
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };

(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q("truncate public.lease_admin_changes, public.nordic_invoices, public.nordic_month_payments, public.load_ticket_import, public.driver_pay_access, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_log_costs, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from storage.objects; delete from auth.users");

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

  // Re-apply fleet_60 twice to verify idempotency
  const mig60 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_60_lease_op_driver.sql'), 'utf8');
  await q(mig60); await q(mig60);
  ok(true, 'fleet_60_lease_op_driver applies cleanly twice');

  const admin = await mkUser('chad@anarchy.test', 'Chad Gross');
  const braden = await mkUser('braden@anarchy.test', 'Braden Fiesel', 'e4e9a7a7-3a73-4dde-8930-cda52a3b3efd');
  const sam = await mkUser('sam@anarchy.test', 'Sam Hired');
  const dan = await mkUser('dan@anarchy.test', 'Dan Driver');
  await q("update public.profiles set role='employee', active=true where id in ($1,$2,$3)", [braden, sam, dan]);
  await q("update public.profiles set lease_operator=true, lease_admin=true where id=$1", [braden]);
  await q("update public.profiles set lease_operator_id=$1 where id=$2", [braden, sam]);

  const unit = async (no, owner, drv) => (await q("insert into public.units (unit_number, type, make, owner_id, driver_id, report_separately) values ($1,'truck','Kenworth',$2,$3,$4) returning id", [no, owner || null, drv || null, !!owner])).rows[0].id;
  const c855 = await unit('C855', braden, braden);
  const c856 = await unit('05/C856', null, dan);

  await q("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','A','B','m3',24,'percent',10)");
  await q("insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 25), ($2, 25), ($3, 25)", [braden, sam, dan]);

  // 1. Braden (lease op + lease admin) submits his own ticket on Anarchy truck 05/C856 and edits it while submitted
  const tAnarchy = (await rows(braden, "insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1, current_date, 'B-ANARCHY', $2, 'Kelt Exploration Ltd', 'A', 'B', 10, 'submitted') returning id", [braden, c856]))[0].id;
  ok(await tryAs(braden, "update public.load_tickets set volume_m3 = 12 where id = $1", [tAnarchy]) === false, 'lease admin can submit and edit his own load on an Anarchy unit');

  // 2. Braden submits a ticket on his own truck C855
  const tOwn = (await rows(braden, "insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1, current_date, 'B-OWN', $2, 'Kelt Exploration Ltd', 'A', 'B', 10, 'submitted') returning id", [braden, c855]))[0].id;

  // Check Braden's server-side pay: paid on 05/C856 (12 * 24 * 25% = 72), NOT paid on C855
  const ym = (await q("select to_char(current_date, 'YYYY-MM') ym")).rows[0].ym;
  const bradenPay = await rows(braden, "select ticket_id, driver_pay from public.my_ticket_pay($1)", [ym]);
  ok(bradenPay.length === 1 && bradenPay[0].ticket_id === tAnarchy && Number(bradenPay[0].driver_pay) === 72, 'lease operator gets normal 25% pay ($72) on Anarchy unit and $0 / excluded on his own unit C855');

  // 3. Sam (lease op driver under Braden) submits tickets on C855, with no truck, and on 05/C856
  const tSamC855 = (await rows(sam, "insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1, current_date, 'S-C855', $2, 'Kelt Exploration Ltd', 'A', 'B', 10, 'submitted') returning id", [sam, c855]))[0].id;
  const tSamNoTruck = (await rows(sam, "insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1, current_date, 'S-NONE', null, 'Kelt Exploration Ltd', 'A', 'B', 10, 'submitted') returning id", [sam]))[0].id;
  const tSamAnarchy = (await rows(sam, "insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1, current_date, 'S-ANARCHY', $2, 'Kelt Exploration Ltd', 'A', 'B', 10, 'submitted') returning id", [sam, c856]))[0].id;

  // Sam gets NO Anarchy pay on any of them
  const samPay = await rows(sam, "select ticket_id, driver_pay from public.my_ticket_pay($1)", [ym]);
  ok(samPay.length === 0, 'lease op driver gets no Anarchy pay in my_ticket_pay');

  // Sam sees only his own tickets
  const samTickets = (await rows(sam, "select ticket_number from public.load_tickets order by 1")).map(r => r.ticket_number);
  ok(samTickets.join() === 'S-ANARCHY,S-C855,S-NONE', 'lease op driver sees only his own tickets');

  // Sam cannot change his own lease_operator_id
  ok(await tryAs(sam, "update public.profiles set lease_operator_id = null where id = $1", [sam]) === 'nochange', 'lease op driver cannot clear his own lease_operator_id');

  // Braden (lease admin) sees Sam's profile even though Sam is not units.driver_id
  const bradenProfiles = (await rows(braden, "select id from public.profiles order by 1")).map(r => r.id);
  ok(bradenProfiles.includes(sam) && !bradenProfiles.includes(dan), 'lease admin sees his lease op driver profile, not unrelated company drivers');

  // Braden (lease admin) sees his own tickets + Sam's C855 and no-truck tickets, NOT Sam's Anarchy-unit ticket
  const bradenTickets = (await rows(braden, "select ticket_number from public.load_tickets order by 1")).map(r => r.ticket_number);
  ok(bradenTickets.join() === 'B-ANARCHY,B-OWN,S-C855,S-NONE', 'lease admin sees his own loads + lease op driver loads on his units (not Anarchy-unit loads of other drivers)');

  // Braden can rate and approve Sam's load on C855
  await rows(braden, "insert into public.load_ticket_rates (id, source, basis, rate_m3) values ($1, 'override', 'm3', 24)", [tSamC855]);
  ok(await tryAs(braden, "update public.load_tickets set status = 'approved' where id = $1", [tSamC855]) === false, 'lease admin can approve his lease op driver load on his unit');

  // Dan (normal company driver) is unaffected
  const tDan = (await rows(dan, "insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1, current_date, 'D-1', $2, 'Kelt Exploration Ltd', 'A', 'B', 10, 'submitted') returning id", [dan, c856]))[0].id;
  const danPay = await rows(dan, "select ticket_id, driver_pay from public.my_ticket_pay($1)", [ym]);
  ok(danPay.length === 1 && danPay[0].ticket_id === tDan && Number(danPay[0].driver_pay) === 60, 'normal company driver pay unchanged ($60)');

  // 4. Lease company settings RLS: Braden (lease admin) saves Fiesel Group. Members can read branding (WO / schedule headers). Writes stay lease admin / Anarchy admin.
  ok(await tryAs(braden, "insert into public.lease_company_settings (id, company_name, primary_color) values ($1, 'Fiesel Group', '#2563eb')", [braden]) === false, 'lease admin can create his own company branding row');
  ok((await rows(sam, "select company_name from public.lease_company_settings")).map(r => r.company_name).join() === 'Fiesel Group', 'lease op driver can read his owning lease op company branding');
  ok((await rows(dan, "select company_name from public.lease_company_settings")).map(r => r.company_name).join() === 'Fiesel Group', 'a company driver can read lease branding for work order headers');
  ok(await tryAs(sam, "update public.lease_company_settings set company_name = 'Hacked' where id = $1", [braden]) === 'nochange', 'lease op driver cannot edit company branding');
  ok(await tryAs(dan, "update public.lease_company_settings set company_name = 'Hacked' where id = $1", [braden]) === 'nochange', 'a company driver cannot edit lease branding');
  ok((await rows(admin, "select company_name from public.lease_company_settings where id = $1", [braden]))[0].company_name === 'Fiesel Group', 'Anarchy admin can see Fiesel Group branding');

  console.log('ALL ' + passed + ' CHECKS PASSED');
  await db.end();
})().catch(e => { console.error(e); process.exit(1); });
