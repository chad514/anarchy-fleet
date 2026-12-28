// fleet_63: drivers SELECT only their own deductions and reimbursements.
// Deduction writes and reimbursement approve/update/delete stay admin-only.
const { Client } = require('pg');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q('truncate public.driver_pay_reimbursements, public.driver_pay_deductions, public.driver_pay_settings, public.load_tickets, public.invites, public.profiles cascade; delete from auth.users;');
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
  const sam = await mkUser('sam@anarchy.test', 'Sam Hauler');
  await q('update public.profiles set role=$2, active=true where id=$1', [dan, 'employee']);
  await q('update public.profiles set role=$2, active=true where id=$1', [sam, 'employee']);

  await as(admin, () => q("insert into public.driver_pay_deductions (driver_id, pay_period_start, amount, type, note) values ($1, '2026-12-01', 40, 'Fuel card', 'Dan fuel'), ($2, '2026-12-01', 15, 'Fuel card', 'Sam fuel')", [dan, sam]));
  const danDeds = await as(dan, () => q('select note, driver_id from public.driver_pay_deductions where not deleted'));
  ok(danDeds.rowCount === 1 && danDeds.rows[0].note === 'Dan fuel' && danDeds.rows[0].driver_id === dan, 'driver reads only his own deductions');
  const samDeds = await as(sam, () => q('select note from public.driver_pay_deductions where not deleted'));
  ok(samDeds.rowCount === 1 && samDeds.rows[0].note === 'Sam fuel', 'the other driver reads only his own deductions');
  ok(await fails(dan, "insert into public.driver_pay_deductions (driver_id, pay_period_start, amount) values ($1, '2026-12-01', 5)", [dan]) === '42501', 'driver cannot insert a deduction');
  const dedUp = await fails(dan, "update public.driver_pay_deductions set amount=1 where driver_id=$1", [dan]);
  ok(dedUp === 'nochange' || dedUp === '42501', 'driver cannot update a deduction (' + dedUp + ')');
  ok(Number((await q("select amount from public.driver_pay_deductions where note='Dan fuel'")).rows[0].amount) === 40, 'deduction amount unchanged after driver update attempt');

  const ins = await as(dan, () => q("insert into public.driver_pay_reimbursements (driver_id, receipt_date, pay_period_start, description, amount, receipt_path, status) values ($1, '2026-12-08', '2026-12-01', 'Shop gloves', 22.50, $2, 'approved') returning id, status, driver_id", [dan, 'reimbursements/' + dan + '/r1.jpg']));
  ok(ins.rows[0].status === 'pending' && ins.rows[0].driver_id === dan, 'driver insert is forced to pending even if the client sent approved');
  const rid = ins.rows[0].id;
  const otherIns = await fails(dan, "insert into public.driver_pay_reimbursements (driver_id, receipt_date, pay_period_start, description, amount, status) values ($1, '2026-12-08', '2026-12-01', 'Not mine', 9, 'pending')", [sam]);
  ok(otherIns === '42501' || otherIns === 'P0001', 'driver cannot insert a reimbursement for someone else (' + otherIns + ')');
  ok((await q("select count(*)::int as n from public.driver_pay_reimbursements where description='Not mine'")).rows[0].n === 0, 'the other-driver insert left no row');
  const danSees = await as(dan, () => q('select description, status from public.driver_pay_reimbursements where not deleted'));
  ok(danSees.rowCount === 1 && danSees.rows[0].description === 'Shop gloves', 'driver reads only his own reimbursements');
  await as(admin, () => q("insert into public.driver_pay_reimbursements (driver_id, receipt_date, pay_period_start, description, amount, status) values ($1, '2026-12-20', '2026-12-16', 'Sam washer', 11, 'pending')", [sam]));
  const samSees = await as(sam, () => q('select description from public.driver_pay_reimbursements where not deleted'));
  ok(samSees.rowCount === 1 && samSees.rows[0].description === 'Sam washer', 'other driver cannot see Dan\'s reimbursement');
  const approve = await fails(dan, "update public.driver_pay_reimbursements set status='approved' where id=$1", [rid]);
  ok(approve !== false, 'driver cannot approve a reimbursement (' + approve + ')');
  ok((await q('select status from public.driver_pay_reimbursements where id=$1', [rid])).rows[0].status === 'pending', 'status stays pending after driver approve attempt');
  await as(admin, () => q("update public.driver_pay_reimbursements set status='approved', reviewed_by=$2, reviewed_at=now() where id=$1", [rid, admin]));
  ok((await q('select status from public.driver_pay_reimbursements where id=$1', [rid])).rows[0].status === 'approved', 'admin can approve a reimbursement');
  const adminAll = await as(admin, () => q('select count(*)::int as n from public.driver_pay_reimbursements where not deleted'));
  ok(adminAll.rows[0].n === 2, 'admin reads every reimbursement');

  await as(dan, () => q("insert into storage.objects (bucket_id, name) values ('safety-files', $1)", ['reimbursements/' + dan + '/r1.jpg']));
  const danFile = await as(dan, () => q("select name from storage.objects where name like 'reimbursements/%'"));
  ok(danFile.rowCount === 1, 'driver can read his own reimbursement receipt');
  const samFile = await as(sam, () => q("select name from storage.objects where name = $1", ['reimbursements/' + dan + '/r1.jpg']));
  ok(samFile.rowCount === 0, 'other driver cannot read that receipt');
  const adminFile = await as(admin, () => q("select name from storage.objects where name = $1", ['reimbursements/' + dan + '/r1.jpg']));
  ok(adminFile.rowCount === 1, 'admin can read the reimbursement receipt');
  ok(await fails(sam, "insert into storage.objects (bucket_id, name) values ('safety-files', $1)", ['reimbursements/' + dan + '/stolen.jpg']) === '42501', 'driver cannot upload a receipt into another driver\'s folder');

  await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
