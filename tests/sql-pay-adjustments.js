// fleet_67: pay_billing_discrepancies is admin-only. Drivers cannot read or write it.
const { Client } = require('pg');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q('truncate public.pay_billing_discrepancies, public.driver_pay_deductions, public.driver_pay_settings, public.load_tickets, public.units, public.invites, public.profiles cascade; delete from auth.users;');
  const mkUser = async (email, name) => (await q("insert into auth.users(email, raw_user_meta_data) values ($1, jsonb_build_object('full_name', $2::text)) returning id", [email, name])).rows[0].id;
  async function as(uid, fn) {
    await q('begin');
    try {
      if (uid) { await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated'); }
      else { await q("select set_config('request.jwt.claims', '{\"role\":\"anon\"}', true)"); await q('set local role anon'); }
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const fails = async (uid, sql, params) => { try { const r = await as(uid, () => q(sql, params)); return r.rowCount === 0 ? 'nochange' : false; } catch (e) { return e.code || e.message; } };

  const admin = await mkUser('owner@anarchy.test', 'Olivia Owner');
  const dan = await mkUser('dan@anarchy.test', 'Dan Driver');
  await q('update public.profiles set role=$2, active=true where id=$1', [dan, 'employee']);
  await q("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('09','truck','Kenworth',2014,'2027-06-01','2027-06-01','2027-06-01')");
  const unit = (await q("select id from units where unit_number='09'")).rows[0].id;
  const ticket = (await q("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1,'2026-12-04','BILL-1',$2,'Kelt','A','B',100,'submitted') returning id", [dan, unit])).rows[0].id;

  const ins = await as(admin, () => q("insert into public.pay_billing_discrepancies (driver_id, ticket_id, pay_period_start, paid_base, approved_billing, deduct_amount, status) values ($1,$2,'2026-12-01',1000,800,50,'pending') returning id, status", [dan, ticket]));
  ok(ins.rows[0].status === 'pending', 'admin can insert a pending billing discrepancy');
  const adminSeen = await as(admin, () => q('select count(*)::int as n from public.pay_billing_discrepancies where not deleted'));
  ok(adminSeen.rows[0].n === 1, 'admin reads the pending billing discrepancy');

  let drvSeen = null; try { drvSeen = (await as(dan, () => q('select count(*)::int as n from public.pay_billing_discrepancies'))).rows[0].n; } catch (e) { drvSeen = e.code || e.message; }
  ok(drvSeen === 0 || drvSeen === '42501', 'driver cannot read billing discrepancies (' + drvSeen + ')');
  ok(await fails(dan, "insert into public.pay_billing_discrepancies (driver_id, ticket_id, pay_period_start, paid_base, approved_billing, deduct_amount) values ($1,$2,'2026-12-01',1000,800,50)", [dan, ticket]) === '42501', 'driver cannot insert a billing discrepancy');
  const drvUp = await fails(dan, "update public.pay_billing_discrepancies set status='approved' where driver_id=$1", [dan]);
  ok(drvUp === 'nochange' || drvUp === '42501', 'driver cannot approve a billing discrepancy (' + drvUp + ')');
  ok((await q("select status from public.pay_billing_discrepancies where ticket_id=$1", [ticket])).rows[0].status === 'pending', 'pending status unchanged after driver update attempt');

  await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
