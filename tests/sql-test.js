// Tests supabase/schema.sql (tables, triggers, Row Level Security) against a local Postgres
// that has tests/supabase-stub.sql applied. Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-test.js
const { Client } = require('pg');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  // clean slate
  await q('truncate public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.driver_equipment, public.defects, public.inspections, storage.objects, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users;');
  const mkUser = async (email, name) => (await q("insert into auth.users(email, raw_user_meta_data) values ($1, jsonb_build_object('full_name', $2::text)) returning id", [email, name])).rows[0].id;
  // run fn as a given user (or anon) inside a transaction that is rolled back on error
  async function as(uid, fn) {
    await q('begin');
    try {
      if (uid) { await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated'); }
      else { await q("select set_config('request.jwt.claims', '{\"role\":\"anon\"}', true)"); await q('set local role anon'); }
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const fails = async (uid, sql, params) => { try { const r = await as(uid, () => q(sql, params)); return r.rowCount === 0 ? 'nochange' : false; } catch (e) { return e.code || e.message; } };

  const admin = await mkUser('Boss@Anarchy.ca', 'Boss Lady');
  const prof = async id => (await q('select * from public.profiles where id=$1', [id])).rows[0];
  let p = await prof(admin);
  ok(p.role === 'admin' && p.active && p.email === 'boss@anarchy.ca' && p.full_name === 'Boss Lady', 'first sign-up becomes active admin (email lower-cased, name from metadata)');
  const stranger = await mkUser('random@gmail.com', 'Random');
  p = await prof(stranger);
  ok(p.role === 'employee' && !p.active, 'second, un-invited sign-up is an employee waiting for approval');
  // admin invites driver
  await as(admin, () => q("insert into public.invites(email, full_name, role, invited_by) values ('driver@anarchy.ca','Dan Driver','employee',$1)", [admin]));
  ok(true, 'admin can add an invite');
  ok(await fails(stranger, "insert into public.invites(email) values ('x@y.z')") === '42501', 'pending user cannot add invites (RLS)');
  const driver = await mkUser('driver@anarchy.ca', 'ignored');
  p = await prof(driver);
  ok(p.role === 'employee' && p.active && p.full_name === 'Dan Driver', 'invited e-mail signs up -> active employee with invited name');
  ok((await q("select count(*)::int c from public.invites")).rows[0].c === 0, 'invite consumed');

  // anon + pending cannot read
  ok(await fails(null, 'select * from public.units') === '42501', 'anon has no access to units');
  ok((await as(stranger, () => q('select * from public.settings'))).rowCount === 0, 'pending user sees no settings');
  ok((await as(stranger, () => q('select * from public.profiles'))).rows.map(r => r.id).join() === stranger, 'pending user sees only own profile');
  ok(await fails(stranger, "insert into public.units(unit_number) values ('X1')") === '42501', 'pending user cannot insert units');

  // admin creates unit + schedule with client UUID
  const uid1 = '11111111-1111-4111-8111-111111111111', sid1 = '22222222-2222-4222-8222-222222222222';
  await as(admin, () => q("insert into public.units(id, unit_number, type, odometer, driver_id, insurance_expiry, updated_at) values ($1,'101','truck',500000,$2,'2027-01-01', now() - interval '1 hour')", [uid1, driver]));
  await as(admin, () => q("insert into public.maintenance_schedules(id, unit_id, name, interval_km, interval_days, last_done_date, last_done_km) values ($1,$2,'Oil change',25000,120,'2026-06-01',480000)", [sid1, uid1]));
  ok(true, 'admin inserts unit and schedule with client-generated UUIDs');
  const lightId = '31313131-3131-4313-8313-313131313131';
  await as(admin, () => q("insert into public.units(id, unit_number, type) values ($1,'2016 Savana','light')", [lightId]));
  ok((await q("select type from public.units where id=$1", [lightId])).rows[0].type === 'light', 'admin can insert a light duty unit');
  ok(await fails(admin, "insert into public.units(unit_number, type) values ('X-BAD','boat')") === '23514', 'units.type rejects values other than truck, trailer or light');
  ok((await as(driver, () => q('select * from public.units'))).rowCount === 2, 'employee can read units (including light duty)');
  ok((await as(driver, () => q('select * from public.profiles'))).rowCount === 1, 'employee reads only their own profile (fleet_35: no co-worker emails or roles)');
  ok((await as(admin, () => q('select * from public.profiles'))).rowCount === 3, 'admin still reads every profile');
  const wn = (await as(driver, () => q('select * from public.worker_names'))).rows;
  ok(wn.length === 3 && wn.every(r => r.full_name && !('email' in r) && !('role' in r)), 'employee reads a names-only directory (id + full name, no email or role)');
  ok(wn.some(r => r.id === admin) && wn.some(r => r.id === driver) && wn.some(r => r.id === stranger), 'the names directory covers every worker');
  ok(await fails(driver, "insert into public.units(unit_number) values ('X2')") === '42501', 'employee cannot insert units');
  ok(await fails(driver, "update public.units set notes='hack' where id=$1", [uid1]) === 'nochange', 'employee update of a unit changes nothing (RLS)');
  ok(await fails(driver, "delete from public.units where id=$1", [uid1]) === 'nochange', 'employee cannot delete units');
  ok(await fails(driver, "insert into public.maintenance_schedules(unit_id,name,interval_km) values ($1,'x',1)", [uid1]) === '42501', 'employee cannot insert schedules');
  ok(await fails(driver, "update public.settings set company_name='Hacked'") === 'nochange', 'employee cannot change settings');
  ok(await fails(driver, "update public.profiles set role='admin' where id=$1", [driver]) === 'nochange', 'employee cannot promote themselves');

  // employee logs maintenance -> server updates schedule + odometer
  const before = (await q('select synced_at from public.maintenance_schedules where id=$1', [sid1])).rows[0].synced_at;
  await as(driver, () => q("insert into public.maintenance_logs(id, unit_id, schedule_id, entry_type, date, odometer, work_done, created_by) values (gen_random_uuid(),$1,$2,'maintenance','2026-11-20',505000,'Oil + filter',$3)", [uid1, sid1, driver]));
  ok(true, 'employee can insert a maintenance log as themselves');
  const s = (await q('select * from public.maintenance_schedules where id=$1', [sid1])).rows[0];
  const u = (await q('select * from public.units where id=$1', [uid1])).rows[0];
  ok(s.last_done_date.toISOString().slice(0, 10) === '2026-11-20' && s.last_done_km === 505000 && s.synced_at > before, 'log resets schedule last done (date + km) server-side and bumps synced_at');
  ok(u.odometer === 505000, 'log with higher odometer updates the unit odometer');
  await as(driver, () => q("insert into public.maintenance_logs(unit_id, entry_type, date, odometer, work_done, created_by) values ($1,'note','2026-11-21',400000,'Older reading',$2)", [uid1, driver]));
  ok((await q('select odometer from public.units where id=$1', [uid1])).rows[0].odometer === 505000, 'lower odometer in a log does not roll the unit back');
  ok(await fails(driver, "insert into public.maintenance_logs(unit_id, date, work_done, created_by) values ($1,'2026-11-21','x',$2)", [uid1, admin]) === '42501', 'employee cannot insert a log on behalf of someone else');
  ok(await fails(driver, "update public.maintenance_logs set work_done='edited'") === 'nochange', 'employee cannot edit logs');
  ok(await fails(stranger, "insert into public.maintenance_logs(unit_id, date, work_done, created_by) values ($1,'2026-11-21','x',$2)", [uid1, stranger]) === '42501', 'pending user cannot insert logs');

  // log dollar amounts are admin-only (not on maintenance_logs, not readable by employees)
  const paidLog = '33333333-3333-4333-8333-333333333333';
  await as(admin, () => q("insert into public.maintenance_logs(id, unit_id, entry_type, date, work_done, created_by) values ($1,$2,'maintenance','2026-11-22','Paid shop work',$3)", [paidLog, uid1, admin]));
  await as(admin, () => q("insert into public.maintenance_log_costs(id, cost) values ($1, 34964.91)", [paidLog]));
  ok(Number((await as(admin, () => q('select cost from public.maintenance_log_costs where id=$1', [paidLog]))).rows[0].cost) === 34964.91, 'admin can read a maintenance log cost');
  const driverLogRow = (await as(driver, () => q('select * from public.maintenance_logs where id=$1', [paidLog]))).rows[0];
  ok(driverLogRow && driverLogRow.work_done === 'Paid shop work' && !Object.prototype.hasOwnProperty.call(driverLogRow, 'cost'), 'employee can read the log row but it has no cost column');
  ok((await as(driver, () => q('select * from public.maintenance_log_costs'))).rowCount === 0, 'employee cannot read any rows from maintenance_log_costs');
  ok(await fails(driver, 'select cost from public.maintenance_logs') === '42703', 'employee cannot select maintenance_logs.cost (column removed)');
  ok(await fails(driver, "insert into public.maintenance_log_costs(id, cost) values ((select id from public.maintenance_logs where work_done='Oil + filter' limit 1), 99.99)") === '42501', 'employee cannot insert a log cost');
  ok(await fails(driver, "update public.maintenance_log_costs set cost=1 where id=$1", [paidLog]) === 'nochange', 'employee cannot update a log cost');

  // last-write-wins
  await as(admin, () => q("update public.units set notes='newer edit', updated_at=now() where id=$1", [uid1]));
  const lww = await fails(admin, "update public.units set notes='stale offline edit', updated_at=now() - interval '2 days' where id=$1", [uid1]);
  ok(lww === 'nochange' && (await q('select notes from public.units where id=$1', [uid1])).rows[0].notes === 'newer edit', 'last-write-wins: an older offline edit does not overwrite a newer one');
  await as(admin, () => q("insert into public.units(id, unit_number, notes, updated_at) values ($1,'101','upserted newer', now()) on conflict (id) do update set notes=excluded.notes, updated_at=excluded.updated_at", [uid1]));
  ok((await q('select notes from public.units where id=$1', [uid1])).rows[0].notes === 'upserted newer', 'upsert (ON CONFLICT) with a newer timestamp applies');
  await as(admin, () => q("update public.units set notes='future clock', updated_at=now() + interval '3 days' where id=$1", [uid1]));
  ok((await q("select updated_at < now() + interval '1 minute' ok from public.units where id=$1", [uid1])).rows[0].ok, 'a device clock far in the future is clamped to server time');

  // soft delete cascade
  await as(admin, () => q("update public.units set deleted=true, updated_at=now() where id=$1", [uid1]));
  const del = (await q("select (select bool_and(deleted) from public.maintenance_schedules where unit_id=$1) s, (select bool_and(deleted) from public.maintenance_logs where unit_id=$1) l", [uid1])).rows[0];
  ok(del.s && del.l, 'soft-deleting a unit soft-deletes its schedules and logs');

  // profiles admin management
  await as(admin, () => q("update public.profiles set active=true where id=$1", [stranger]));
  ok((await prof(stranger)).active, 'admin approves a pending user');
  await as(admin, () => q("update public.profiles set role='admin' where id=$1", [driver]));
  ok((await prof(driver)).role === 'admin', 'admin promotes a user to admin');
  await as(admin, () => q("update public.profiles set role='employee' where id=$1", [driver]));
  const last = await fails(admin, "update public.profiles set role='employee' where id=$1", [admin]);
  ok(last === 'P0001', 'the last active admin cannot be demoted');
  await as(admin, () => q("update public.settings set company_name='Anarchy Logistics Ltd', logo='data:image/png;base64,AAAA', window_1_days=30"));
  ok((await as(driver, () => q('select company_name, logo from public.settings'))).rows[0].logo.startsWith('data:'), 'admin saves settings (logo as data URL); employee reads them');
  ok((await as(admin, () => q("select public.is_admin() a"))).rows[0].a && !(await as(driver, () => q("select public.is_admin() a"))).rows[0].a, 'is_admin() helper');

  // ---------- trip inspections, defects, photo storage ----------
  const uid2 = '33333333-3333-4333-8333-333333333333', tr2 = '44444444-4444-4444-8444-444444444444';
  await as(admin, () => q("insert into public.units(id, unit_number, type, odometer, driver_id) values ($1,'202','truck',100000,$3), ($2,'T-9','trailer',null,$3)", [uid2, tr2, driver]));
  const insp = '55555555-5555-4555-8555-555555555555', def1 = '66666666-6666-4666-8666-666666666666';
  const items = JSON.stringify([{ key: 'tires', label: 'Tires', status: 'major', note: 'flat', unit_id: uid2, photos: [insp + '/tires-1.jpg'] }, { key: 'horn', label: 'Horn', status: 'ok' }]);
  ok(await fails(driver, "insert into public.inspections(id, unit_id, driver_id, driver_name, items, result, certified) values (gen_random_uuid(),$1,$2,'Dan',$3,'major',false)", [uid2, driver, items]) === '42501', 'driver cannot submit an inspection without the certification');
  ok(await fails(driver, "insert into public.inspections(id, unit_id, driver_id, driver_name, items, result, certified) values (gen_random_uuid(),$1,$2,'Dan',$3,'ok',true)", [uid2, admin, items]) === '42501', 'driver cannot submit an inspection in someone else\'s name');
  await as(driver, () => q("insert into public.inspections(id, kind, unit_id, trailer_ids, driver_id, driver_name, odometer, items, result, certified, signature_path, photo_paths) values ($1,'pre_trip',$2,array[$3]::uuid[],$4,'Dan Driver',101500,$5,'major',true,$6,array[$7])", [insp, uid2, tr2, driver, items, insp + '/signature.png', insp + '/tires-1.jpg']));
  ok(true, 'driver submits a signed pre-trip (client UUID, trailer list, JSON checklist)');
  ok((await q('select odometer from public.units where id=$1', [uid2])).rows[0].odometer === 101500, 'pre-trip odometer raises the truck odometer server-side');
  await as(driver, () => q("insert into public.defects(id, inspection_id, unit_id, item_key, item_label, severity, note, photo_paths, reported_by) values ($1,$2,$3,'tires','Tires','major','flat',array[$4],$5)", [def1, insp, uid2, insp + '/tires-1.jpg', driver]));
  ok(true, 'driver records an open major defect');
  ok(await fails(driver, "insert into public.defects(unit_id, item_key, item_label, severity, status, reported_by) values ($1,'x','x','minor','repaired',$2)", [uid2, driver]) === '42501', 'driver cannot create an already-repaired defect');
  ok(await fails(driver, "update public.inspections set result='ok', items='[]' where id=$1", [insp]) === 'nochange', 'driver cannot edit a submitted inspection (RLS)');
  const ups = await fails(driver, "insert into public.inspections(id, unit_id, driver_id, driver_name, items, result, certified, updated_at) values ($1,$2,$3,'Dan','[]','ok',true, now()) on conflict (id) do update set result=excluded.result, items=excluded.items, updated_at=excluded.updated_at", [insp, uid2, driver]);
  ok(ups === '42501', 'driver upsert over a submitted inspection is refused (' + ups + ')');
  ok(await fails(driver, "update public.defects set status='repaired' where id=$1", [def1]) === '42501', 'driver cannot mark a defect repaired without the date, a note and their own name (fleet_38)');
  ok(await fails(driver, "update public.defects set status='repaired', repaired_at=current_date, repair_note='x', repaired_by=$2 where id=$1", [def1, admin]) === '42501', 'driver cannot file a repair in someone else\'s name (fleet_38)');
  // fleet_38: an employee may close one open defect, and nothing else
  const def2 = (await as(driver, () => q("insert into public.defects(unit_id, item_key, item_label, severity, reported_by) values ($1,'repair_sheet','Wipers streak','minor',$2) returning id", [uid2, driver]))).rows[0].id;
  const logOther = (await as(admin, () => q("insert into public.maintenance_logs(unit_id, entry_type, date, work_done, created_by) values ($1,'maintenance',current_date,'admin job',$2) returning id", [uid2, admin]))).rows[0].id;
  const logMine = (await as(driver, () => q("insert into public.maintenance_logs(unit_id, entry_type, date, work_done, created_by) values ($1,'maintenance',current_date,'Defect repaired',$2) returning id", [uid2, driver]))).rows[0].id;
  await as(driver, () => q("update public.defects set status='repaired', repaired_at=current_date, repair_note='New blades', repaired_by=$2, log_id=$3, severity='major', item_label='changed', note='changed', photo_paths=array['x'], deleted=true, reported_by=$2 where id=$1", [def2, driver, logOther]));
  const c2 = (await q('select * from public.defects where id=$1', [def2])).rows[0];
  ok(c2.status === 'repaired' && c2.repaired_by === driver && c2.repair_note === 'New blades' && String(c2.repaired_at).length > 0, 'employee files an open repair as repaired, recorded under their own name (fleet_38)');
  ok(c2.severity === 'minor' && c2.item_label === 'Wipers streak' && c2.note === null && c2.photo_paths.length === 0 && c2.deleted === false && c2.reported_by === driver && c2.unit_id === uid2, 'nothing else on the defect changed when the employee closed it (fleet_38)');
  ok(c2.log_id === null, 'employee cannot link someone else\'s maintenance entry (fleet_38)');
  ok(await fails(driver, "update public.defects set status='open' where id=$1", [def2]) === 'nochange', 'employee cannot reopen a repaired defect (fleet_38)');
  ok(await fails(driver, "update public.defects set repair_note='edited' where id=$1", [def2]) === 'nochange', 'employee cannot edit a repaired defect (fleet_38)');
  ok(await fails(driver, "delete from public.defects where id=$1", [def2]) === 'nochange', 'employee cannot delete a defect (fleet_38)');
  const def3 = (await as(driver, () => q("insert into public.defects(unit_id, item_key, item_label, severity, reported_by) values ($1,'repair_sheet','Mirror loose','minor',$2) returning id", [uid2, driver]))).rows[0].id;
  await as(driver, () => q("update public.defects set status='repaired', repaired_at=current_date, repair_note='Tightened', repaired_by=$2, log_id=$3 where id=$1", [def3, driver, logMine]));
  ok((await q('select log_id from public.defects where id=$1', [def3])).rows[0].log_id === logMine, 'employee links their own maintenance entry to the repair (fleet_38)');
  ok((await as(driver, () => q('select * from public.defect_repair_costs'))).rowCount === 0 && await fails(driver, "insert into public.defect_repair_costs(id, cost) values ($1, 5)", [def3]) === '42501', 'repair costs stay admin-only after fleet_38');
  ok(await fails(driver, "delete from public.inspections where id=$1", [insp]) === 'nochange', 'driver cannot delete an inspection');
  await as(admin, () => q("update public.inspections set result='ok', items='[]', driver_name='Changed', repair_note='Tire replaced at Kal Tire', updated_at=now() where id=$1", [insp]));
  const li = (await q('select result, driver_name, repair_note, jsonb_array_length(items) n from public.inspections where id=$1', [insp])).rows[0];
  ok(li.result === 'major' && li.driver_name === 'Dan Driver' && li.n === 2 && li.repair_note === 'Tire replaced at Kal Tire', 'inspection is immutable even for admins; only the admin repair note changes');
  await as(admin, () => q("update public.defects set status='repaired', repaired_at=current_date, repair_note='new tire', repaired_by=$2, updated_at=now() where id=$1", [def1, admin]));
  await as(admin, () => q("insert into public.defect_repair_costs(id, cost) values ($1, 450)", [def1]));
  ok((await q('select status from public.defects where id=$1', [def1])).rows[0].status === 'repaired', 'admin marks the defect repaired');
  ok(Number((await as(admin, () => q('select cost from public.defect_repair_costs where id=$1', [def1]))).rows[0].cost) === 450, 'admin can read a defect repair cost');
  const driverDef = (await as(driver, () => q('select * from public.defects where id=$1', [def1]))).rows[0];
  ok(driverDef && driverDef.status === 'repaired' && !Object.prototype.hasOwnProperty.call(driverDef, 'repair_cost'), 'employee can read the defect but it has no repair_cost column');
  ok((await as(driver, () => q('select * from public.defect_repair_costs'))).rowCount === 0, 'employee cannot read any rows from defect_repair_costs');
  ok(await fails(driver, 'select repair_cost from public.defects') === '42703', 'employee cannot select defects.repair_cost (column removed)');
  ok(await fails(driver, "insert into public.defect_repair_costs(id, cost) values ($1, 99.99)", [def1]) === '42501', 'employee cannot insert a defect repair cost');
  ok(await fails(driver, "update public.defect_repair_costs set cost=1 where id=$1", [def1]) === 'nochange', 'employee cannot update a defect repair cost');
  ok((await as(driver, () => q('select count(*)::int n from public.inspections'))).rows[0].n === 1 && (await as(driver, () => q('select count(*)::int n from public.defects'))).rows[0].n === 3, 'drivers can read inspections and defects');
  ok((await as(stranger, () => q('select count(*)::int n from public.defects'))).rows[0].n === 3, '(approved earlier) member can read defects');
  // storage bucket + policies
  const b = (await q("select public, file_size_limit, allowed_mime_types from storage.buckets where id='inspection-photos'")).rows[0];
  ok(b && b.public === false && b.allowed_mime_types.includes('image/jpeg'), 'private inspection-photos bucket created (JPEG/PNG, 5 MB limit)');
  await as(driver, () => q("insert into storage.objects(bucket_id, name, owner) values ('inspection-photos', $1, $2)", [insp + '/tires-1.jpg', driver]));
  ok(true, 'driver can upload a photo object to the bucket');
  ok((await as(driver, () => q("select name from storage.objects where bucket_id='inspection-photos'"))).rowCount === 1, 'driver can read photo objects');
  // ---------- driver equipment selection ----------
  await as(driver, () => q("insert into public.driver_equipment(id, driver_id, truck_id, trailer_ids, selected_at) values ($1,$1,$2,array[$3]::uuid[], now())", [driver, uid2, tr2]));
  ok((await q('select truck_id, trailer_ids, synced_at is not null s from public.driver_equipment where id=$1', [driver])).rows[0].trailer_ids[0] === tr2, 'driver can save their own truck + trailer selection');
  await as(driver, () => q("update public.driver_equipment set trailer_ids='{}', updated_at=now() where id=$1", [driver]));
  ok((await q('select cardinality(trailer_ids) n from public.driver_equipment where id=$1', [driver])).rows[0].n === 0, 'driver can change their own selection');
  ok(await fails(driver, "insert into public.driver_equipment(id, driver_id, truck_id) values (gen_random_uuid(),$1,$2)", [stranger, uid2]) === '42501', 'driver cannot create a selection for another driver (RLS)');
  await as(stranger, () => q("insert into public.driver_equipment(id, driver_id, truck_id, selected_at) values ($1,$1,$2, now())", [stranger, uid2]));
  ok(true, 'a second driver can pick the same truck (allowed; the app warns)');
  ok(await fails(driver, "update public.driver_equipment set truck_id=null, updated_at=now() where id=$1", [stranger]) === 'nochange', "driver cannot change another driver's selection (RLS)");
  ok(await fails(driver, "update public.driver_equipment set driver_id=$1, updated_at=now() where id=$2", [stranger, driver]) === '42501', 'driver cannot hand their selection row to someone else');
  const up = await fails(driver, "insert into public.driver_equipment(id, driver_id, truck_id, updated_at) values ($1,$1,null, now()) on conflict (id) do update set truck_id=excluded.truck_id, updated_at=excluded.updated_at", [stranger]);
  ok(up === '42501', "driver upsert over another driver's selection is refused (" + up + ')');
  ok(await fails(driver, "delete from public.driver_equipment where id=$1", [stranger]) === 'nochange', 'driver cannot delete selections');
  ok(await fails(driver, "update public.driver_equipment set trailer_ids=array[$2,$2,$2]::uuid[], updated_at=now() where id=$1", [driver, tr2]) === '23514', 'at most 2 trailers');
  ok(await fails(driver, "insert into public.driver_equipment(id, driver_id) values (gen_random_uuid(),$1)", [driver]) === '23505', 'one current selection per driver');
  ok((await as(driver, () => q('select count(*)::int n from public.driver_equipment'))).rows[0].n === 2, 'drivers can see who is running what');
  await as(admin, () => q("update public.driver_equipment set truck_id=null, updated_at=now() where id=$1", [stranger]));
  ok((await q('select truck_id from public.driver_equipment where id=$1', [stranger])).rows[0].truck_id === null, "admin can change any driver's selection");
  await as(admin, () => q("update public.profiles set active=false where id=$1", [stranger]));
  ok(await fails(stranger, "insert into storage.objects(bucket_id, name, owner) values ('inspection-photos','x/y.jpg',$1)", [stranger]) === '42501', 'disabled user cannot upload photos');
  ok((await as(stranger, () => q("select name from storage.objects"))).rowCount === 0, 'disabled user cannot see photos');
  ok(await fails(null, "select * from public.inspections") === '42501', 'anon has no access to inspections');
  ok(await fails(null, "select * from public.driver_equipment") === '42501', 'anon has no access to driver equipment');
  ok(await fails(stranger, "update public.driver_equipment set truck_id=$2, updated_at=now() where id=$1", [stranger, uid2]) === 'nochange', 'disabled user cannot change their selection');
  ok(await fails(driver, "delete from storage.objects") === 'nochange', 'driver cannot delete photos');
  await as(admin, () => q("update public.units set deleted=true, updated_at=now() where id=$1", [uid2]));
  ok((await q('select deleted from public.defects where id=$1', [def1])).rows[0].deleted, 'deleting a unit also soft-deletes its defects');
  // =====================================================================
  // ---------- safety & compliance: RLS, guards, quiz marking, storage ----------
  // =====================================================================
  await as(admin, () => q("insert into public.invites(email, full_name, role, invited_by) values ('sam@anarchy.ca','Sam Second','employee',$1)", [admin]));
  const sam = await mkUser('sam@anarchy.ca', 'x');
  const one = async (sql, p) => (await q(sql, p)).rows[0];
  // documents + sign-off
  const pol = 'a1111111-1111-4111-8111-111111111111', draft = 'a2222222-2222-4222-8222-222222222222';
  await as(admin, () => q("insert into public.documents(id, category, title, version, published, requires_signoff, audience, created_by) values ($1,'policy','Drug and alcohol policy',1,true,true,'all',$3), ($2,'policy','Draft policy',1,false,true,'all',$3)", [pol, draft, admin]));
  ok((await as(driver, () => q('select id from public.documents'))).rows.map(r => r.id).join() === pol, 'workers see published documents only (draft hidden)');
  const polAdmin = 'd0000000-0000-4000-8000-0000000000ad', polSam = 'd0000000-0000-4000-8000-000000000051';
  await as(admin, () => q("insert into public.documents(id, category, title, version, published, requires_signoff, audience, assigned_to, created_by) values ($1,'policy','Admins only memo',1,true,false,'admin','{}',$4), ($2,'policy','Sam only SOP',1,true,false,'selected',array[$3]::uuid[],$4)", [polAdmin, polSam, sam, admin]));
  ok((await as(driver, () => q('select id from public.documents'))).rows.map(r => r.id).sort().join() === pol, 'employee does not see admin-only or another worker\'s selected documents (fleet_35)');
  ok((await as(sam, () => q('select id from public.documents'))).rows.map(r => r.id).sort().join(',') === [pol, polSam].sort().join(','), 'a selected document is visible to the worker it names');
  ok((await as(admin, () => q('select id from public.documents'))).rowCount === 4, 'admin still sees every document including drafts');
  await as(admin, () => q('delete from public.documents where id in ($1,$2)', [polAdmin, polSam]));
  ok(await fails(driver, "insert into public.documents(title) values ('x')") === '42501', 'workers cannot add documents');
  ok(await fails(driver, "update public.documents set title='hack', updated_at=now() where id=$1", [pol]) === 'nochange', 'workers cannot change documents');
  const ack1 = 'a3333333-3333-4333-8333-333333333333';
  await as(driver, () => q("insert into public.acknowledgements(id, kind, item_id, version, worker_id, signer_name, signature_path) values ($1,'document',$2,1,$3,'Dan Driver',$4)", [ack1, pol, driver, 'sig/' + driver + '/' + ack1 + '.png']));
  ok(true, 'worker signs a policy (acknowledgement with signature path)');
  ok(await fails(driver, "insert into public.acknowledgements(kind, item_id, version, worker_id) values ('document',$1,1,$2)", [pol, driver]) === '23505', 'the same version can only be signed once');
  ok(await fails(driver, "insert into public.acknowledgements(kind, item_id, version, worker_id) values ('document',$1,1,$2)", [pol, sam]) === '42501', 'a worker cannot sign for someone else');
  ok(await fails(driver, "update public.acknowledgements set signed_at = now() - interval '1 year', updated_at=now() where id=$1", [ack1]) === 'nochange', 'a signature cannot be changed afterwards');
  ok((await as(sam, () => q('select * from public.acknowledgements'))).rowCount === 0 && (await as(admin, () => q('select * from public.acknowledgements'))).rowCount === 1, "workers see only their own signatures; admins see all");
  await as(admin, () => q("update public.documents set version=2, updated_at=now() where id=$1", [pol]));
  await as(driver, () => q("insert into public.acknowledgements(kind, item_id, version, worker_id, signer_name) values ('document',$1,2,$2,'Dan Driver')", [pol, driver]));
  ok((await one("select count(*)::int n from public.acknowledgements where item_id=$1 and worker_id=$2", [pol, driver])).n === 2, 'new version -> the worker signs again (history kept)');
  // tickets
  const tk = 'a4444444-4444-4444-8444-444444444444';
  await as(driver, () => q("insert into public.tickets(id, worker_id, ticket_type, expires_on, verified, verified_by, photo_paths) values ($1,$2,'H2S Alive', current_date + 10, true, $2, array[$3])", [tk, driver, 'tickets/' + driver + '/' + tk + '/card-1.jpg']));
  ok((await one('select verified, verified_by from public.tickets where id=$1', [tk])).verified === false, 'a worker cannot mark their own ticket verified');
  ok(await fails(driver, "insert into public.tickets(worker_id, ticket_type) values ($1,'TDG')", [sam]) === '42501', 'a worker cannot add tickets for someone else');
  ok((await as(sam, () => q('select * from public.tickets'))).rowCount === 0, "workers cannot see each other's tickets");
  await as(admin, () => q("update public.tickets set verified=true, verified_by=$2, updated_at=now() where id=$1", [tk, admin]));
  ok((await one('select verified from public.tickets where id=$1', [tk])).verified === true, 'admin verifies the ticket');
  await as(driver, () => q("update public.tickets set ticket_number='H-1', updated_at=now() where id=$1", [tk]));
  ok((await one('select verified, ticket_number from public.tickets where id=$1', [tk])).verified === false, "a worker's change sends the ticket back for checking");
  // worker records
  await as(driver, () => q("insert into public.worker_records(id, worker_id, licence_class, licence_expiry) values ($1,$1,'1', current_date + 400)", [driver]));
  ok((await as(sam, () => q('select * from public.worker_records'))).rowCount === 0 && (await as(admin, () => q('select * from public.worker_records'))).rowCount === 1, "worker details are private (own + admins)");
  ok(await fails(sam, "insert into public.worker_records(id, worker_id) values ($1,$1)", [driver]) === '42501', "a worker cannot create someone else's record");
  // FLHA
  const hz = 'a5555555-5555-4555-8555-555555555555';
  await as(driver, () => q("insert into public.hazard_assessments(id, worker_id, job, hazards, signature_path) values ($1,$2,'Haul to lease',$3,$4)", [hz, driver, JSON.stringify([{ key: 'ice', label: 'Ice', control: 'chains' }]), 'flha/' + driver + '/' + hz + '/signature.png']));
  ok(await fails(sam, "insert into public.hazard_assessments(worker_id, job) values ($1,'x')", [driver]) === '42501', 'a worker cannot file an FLHA as someone else');
  await as(driver, () => q("update public.hazard_assessments set job='changed', status='closed', closed_at=now(), close_note='done', updated_at=now() where id=$1", [hz]));
  const h1 = await one('select job, status from public.hazard_assessments where id=$1', [hz]);
  ok(h1.job === 'Haul to lease' && h1.status === 'closed', 'FLHA author can close it out but not change what was signed');
  ok((await as(sam, () => q('select * from public.hazard_assessments'))).rowCount === 0, "workers cannot see each other's FLHAs");
  // incidents
  const inc = 'a6666666-6666-4666-8666-666666666666';
  await as(driver, () => q("insert into public.incidents(id, reported_by, occurred_at, incident_type, description, status, root_cause, photo_paths) values ($1,$2, now(), 'near_miss', 'Trailer slid on ice', 'closed', 'hack', array[$3])", [inc, driver, 'incidents/' + driver + '/' + inc + '/photos-1.jpg']));
  const i1 = await one('select status, root_cause from public.incidents where id=$1', [inc]);
  ok(i1.status === 'reported' && i1.root_cause === null, 'a worker report always starts as "reported" (cannot fill in the investigation)');
  ok(await fails(driver, "update public.incidents set description='edited', updated_at=now() where id=$1", [inc]) === 'nochange', 'a submitted incident report cannot be edited by the worker');
  ok(await fails(sam, "insert into public.incidents(reported_by, occurred_at, description) values ($1, now(), 'x')", [driver]) === '42501', 'a worker cannot report as someone else');
  ok((await as(sam, () => q('select * from public.incidents'))).rowCount === 0, "workers cannot see each other's incident reports");
  await as(admin, () => q("update public.incidents set status='investigating', root_cause='No traction aids', investigated_by=$2, updated_at=now() where id=$1", [inc, admin]));
  ok((await one('select status from public.incidents where id=$1', [inc])).status === 'investigating', 'admin investigates');
  // corrective actions
  const ca = 'a7777777-7777-4777-8777-777777777777';
  ok(await fails(driver, "insert into public.corrective_actions(title) values ('x')") === '42501', 'workers cannot create corrective actions');
  await as(admin, () => q("insert into public.corrective_actions(id, source_type, source_id, title, owner_id, due_date) values ($1,'incident',$2,'Carry chains Nov-Mar',$3, current_date + 7)", [ca, inc, driver]));
  ok((await as(sam, () => q('select * from public.corrective_actions'))).rowCount === 0 && (await as(driver, () => q('select * from public.corrective_actions'))).rowCount === 1, 'the owner sees their corrective action; others do not');
  await as(driver, () => q("update public.corrective_actions set status='done', completion_note='Chains bought', title='renamed', owner_id=$2, updated_at=now() where id=$1", [ca, sam]));
  const c1 = await one('select status, title, owner_id from public.corrective_actions where id=$1', [ca]);
  ok(c1.status === 'done' && c1.title === 'Carry chains Nov-Mar' && c1.owner_id === driver, 'owner marks it done (cannot rename or reassign it)');
  ok(await fails(driver, "update public.corrective_actions set status='closed', updated_at=now() where id=$1", [ca]) === '42501', 'only an admin can close a corrective action');
  ok(await fails(sam, "update public.corrective_actions set status='done', updated_at=now() where id=$1", [ca]) === 'nochange', "a worker cannot update someone else's corrective action");
  await as(admin, () => q("update public.corrective_actions set status='closed', closed_at=now(), closed_by=$2, updated_at=now() where id=$1", [ca, admin]));
  ok((await one('select status from public.corrective_actions where id=$1', [ca])).status === 'closed', 'admin closes the corrective action');
  // training: quiz marked on the server, pass issues a completion record
  const crs = 'a8888888-8888-4888-8888-888888888888';
  await as(admin, () => q("insert into public.courses(id, title, questions, pass_mark, renewal_months, required, published) values ($1,'WHMIS 2015 refresher',$2,80,12,true,true)", [crs, JSON.stringify([{ q: 'Q1', options: ['a', 'b'] }, { q: 'Q2', options: ['a', 'b', 'c'] }])]));
  await as(admin, () => q("insert into public.course_keys(id, answers) values ($1, array[1,2])", [crs]));
  ok((await as(driver, () => q('select * from public.course_keys'))).rowCount === 0, 'workers cannot read the answer key');
  await as(driver, () => q("insert into public.course_attempts(id, course_id, worker_id, answers, score, passed) values ('a9999999-9999-4999-8999-999999999991',$1,$2,array[0,2],100,true)", [crs, driver]));
  const at1 = await one("select score, passed from public.course_attempts where id='a9999999-9999-4999-8999-999999999991'");
  ok(at1.score === 50 && at1.passed === false, 'the server marks the quiz (50%, not passed) — client score ignored');
  ok((await one('select count(*)::int n from public.training_records where worker_id=$1', [driver])).n === 0, 'a failed quiz issues no completion');
  await as(driver, () => q("insert into public.course_attempts(id, course_id, worker_id, answers) values ('a9999999-9999-4999-8999-999999999992',$1,$2,array[1,2])", [crs, driver]));
  const tr = await one('select title, source, score, completed_on, expires_on, (expires_on = (completed_on + interval \'12 months\')::date) yr from public.training_records where worker_id=$1', [driver]);
  ok(tr && tr.source === 'course' && tr.score === 100 && tr.yr && tr.title === 'WHMIS 2015 refresher', 'a passed quiz issues a completion record that expires after the renewal interval');
  ok(await fails(driver, "insert into public.training_records(worker_id, title, completed_on) values ($1,'fake',current_date)", [driver]) === '42501', 'workers cannot write their own training records');
  ok(await fails(driver, "update public.course_attempts set passed=true, updated_at=now() where id='a9999999-9999-4999-8999-999999999991'") === 'nochange', 'workers cannot change an attempt');
  ok((await as(sam, () => q('select * from public.training_records'))).rowCount === 0, "workers cannot see each other's training records");
  // meetings
  const mt = 'abbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await as(sam, () => q("insert into public.meetings(id, topic, created_by, attendees) values ($1,'Winter driving',$2,$3)", [mt, sam, JSON.stringify([{ worker_id: sam, name: 'Sam', signature_path: 'meetings/' + mt + '/sig-1.png' }])]));
  ok((await as(driver, () => q('select * from public.meetings'))).rowCount === 1, 'any worker can run a toolbox talk and everyone sees meeting records');
  ok(await fails(driver, "update public.meetings set topic='x', updated_at=now() where id=$1", [mt]) === 'nochange', "only the meeting's creator (or an admin) can update it");
  // safety-files storage bucket
  const sb2 = await one("select public, file_size_limit, allowed_mime_types from storage.buckets where id='safety-files'");
  ok(sb2 && sb2.public === false && sb2.file_size_limit === '10485760' && sb2.allowed_mime_types.includes('application/pdf'), 'private safety-files bucket (10 MB, photos + PDF)');
  await as(driver, () => q("insert into storage.objects(bucket_id, name, owner) values ('safety-files', $1, $2)", ['incidents/' + driver + '/' + inc + '/photos-1.jpg', driver]));
  ok(true, 'worker uploads their own incident photo');
  ok(await fails(driver, "insert into storage.objects(bucket_id, name, owner) values ('safety-files', $1, $2)", ['incidents/' + sam + '/x/1.jpg', driver]) === '42501', "worker cannot upload into someone else's folder");
  ok(await fails(driver, "insert into storage.objects(bucket_id, name, owner) values ('safety-files', 'docs/x/policy.pdf', $1)", [driver]) === '42501', 'workers cannot upload library documents');
  await as(admin, () => q("insert into storage.objects(bucket_id, name, owner) values ('safety-files', 'docs/x/policy.pdf', $1)", [admin]));
  ok((await as(sam, () => q("select name from storage.objects where bucket_id='safety-files'"))).rows.map(r => r.name).join() === 'docs/x/policy.pdf', "workers read library files but not other people's incident photos");
  ok((await as(admin, () => q("select name from storage.objects where bucket_id='safety-files'"))).rowCount === 2, 'admins read every safety file');
  for (const t of ['documents', 'tickets', 'incidents', 'acknowledgements', 'course_keys', 'training_records', 'worker_records'])
    ok(await fails(null, 'select * from public.' + t) === '42501', 'anon has no access to ' + t);
  ok((await as(stranger, () => q('select * from public.documents'))).rowCount === 0, 'disabled users see no documents');
  // ---- truck & trailer binder ----
  ok(await fails(null, 'select * from public.binder_docs') === '42501', 'anon has no access to binder_docs');
  ok((await as(admin, () => q("select public.unit_folder_is_mine('not-a-uuid') a, public.unit_folder_is_mine(null) b"))).rows[0].a === false, 'binder storage folder check is safe for non-uuid folder names');
  await as(admin, () => q("insert into public.binder_docs (unit_id, item_key, doc_number) select id, 'sfc', 'AB-1' from public.units where not deleted limit 1"));
  ok((await as(stranger, () => q('select * from public.binder_docs'))).rowCount === 0, 'unapproved users see no binder rows');
  ok(await fails(admin, "insert into public.binder_docs (unit_id, item_key) select id, 'Bad Key!' from public.units limit 1") === '23514', 'binder item keys are checked');
  ok(await fails(admin, "insert into public.binder_docs (unit_id, item_key, interval_months) select id, 'tank_v', 0 from public.units limit 1") === '23514', 'tank test intervals must be 1-240 months');
  await as(admin, () => q("insert into public.binder_docs (unit_id, item_key, done_on, interval_months, facility_reg) select id, 'hose_abc123', current_date, 12, 'CT-1' from public.units where not deleted limit 1"));
  ok((await as(admin, () => q("select count(*)::int n from public.binder_docs where item_key = 'hose_abc123' and interval_months = 12"))).rows[0].n === 1, 'hose / tank rows store date done, interval and facility number');
  ok(await fails(admin, "update public.units set tank_spec = repeat('x', 41)") === '23514', 'tank spec length is checked');
  // ---- load tickets (field / truck tickets) ----
  ok(await fails(null, 'select * from public.load_tickets') === '42501', 'anon has no access to load_tickets');
  const ltUnit = (await one("select id from public.units where not deleted order by unit_number limit 1")).id;
  const lt1 = '7a000000-0000-4000-8000-000000000001';
  await as(driver, () => q("insert into public.load_tickets (id, driver_id, ticket_date, ticket_number, unit_id, customer, volume_m3, loads, hours, status, approved_by) values ($1,$2,'2026-12-01','T-100',$3,'Acme Oil',30.5,2,4.25,'approved',$2)", [lt1, driver, ltUnit]));
  let ltr = await one('select * from public.load_tickets where id=$1', [lt1]);
  ok(ltr.status === 'submitted' && ltr.approved_by === null && ltr.driver_id === driver && Number(ltr.volume_m3) === 30.5, "a driver's ticket is always 'submitted' (drivers cannot approve their own)");
  ok(await fails(driver, "insert into public.load_tickets (driver_id, ticket_date, unit_id) values ($1, current_date, $2)", [sam, ltUnit]) === '42501', 'a driver cannot add load tickets for someone else');
  await as(sam, () => q("insert into public.load_tickets (driver_id, ticket_date, unit_id, volume_m3) values ($1, '2026-12-02', $2, 10)", [sam, ltUnit]));
  ok((await as(sam, () => q('select * from public.load_tickets'))).rowCount === 1, "drivers see only their own load tickets");
  ok((await as(driver, () => q('select * from public.load_tickets'))).rowCount === 1, "drivers do not see other drivers' load tickets");
  ok((await as(admin, () => q('select * from public.load_tickets'))).rowCount === 2, 'admin sees every load ticket');
  ok((await as(stranger, () => q('select * from public.load_tickets'))).rowCount === 0, 'disabled users see no load tickets');
  ok(await fails(sam, "update public.load_tickets set notes='x', updated_at=now() where id=$1", [lt1]) === 'nochange', "a driver cannot change another driver's ticket");
  ok(await fails(driver, "update public.load_tickets set driver_id=$2, updated_at=now() where id=$1", [lt1, sam]) === '42501', 'a driver cannot hand a ticket to someone else');
  ok(await fails(admin, "update public.load_tickets set status='approved', updated_at=now() where id=$1", [lt1]) === '23514', 'admin cannot approve a ticket until a rate is set');
  ok(await fails(driver, "delete from public.load_tickets where id=$1", [lt1]) === 'nochange', 'drivers cannot hard-delete tickets');
  ok(await fails(admin, "insert into public.load_tickets (driver_id, ticket_date, volume_m3) values ($1, current_date, -1)", [driver]) === '23514', 'negative volumes are refused');
  ok(await fails(admin, "insert into public.load_tickets (driver_id, ticket_date, hours) values ($1, current_date, 49)", [driver]) === '23514', 'hours over 48 are refused');
  await as(driver, () => q("insert into storage.objects(bucket_id, name, owner) values ('safety-files', $1, $2)", ['loads/' + driver + '/' + lt1 + '-a-1.jpg', driver]));
  ok(await fails(driver, "insert into storage.objects(bucket_id, name, owner) values ('safety-files', $1, $2)", ['loads/' + sam + '/x-1.jpg', driver]) === '42501', "a driver cannot upload into another driver's ticket photos");
  ok((await as(sam, () => q("select name from storage.objects where name like 'loads/%'"))).rowCount === 0, "drivers cannot see other drivers' ticket photos");
  ok((await as(admin, () => q("select name from storage.objects where name like 'loads/%'"))).rowCount === 1, 'admin sees ticket photos');
  // ---- load ticket rates (admin only) ----
  ok(await fails(null, 'select * from public.customer_rates') === '42501', 'anon has no access to customer_rates');
  ok(await fails(null, 'select * from public.load_ticket_rates') === '42501', 'anon has no access to load_ticket_rates');
  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_m3, rate_hour, rate_wait, chainup_charge) values ('  Acme Oil ', 'm3', 12.5, 140, 90, 50)"));
  ok(await fails(admin, "update public.load_tickets set status='approved', updated_at=now() where id = (select id from public.load_tickets where driver_id=$1)", [sam]) === '23514', 'a ticket with no customer does not use another customer\'s rate (and there is no default yet)');
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [lt1]));
  ltr = await one('select * from public.load_tickets where id=$1', [lt1]);
  ok(ltr.status === 'approved' && ltr.approved_by === admin && ltr.approved_at, 'admin approves a ticket once the customer rate is set (approved by / at filled in)');
  ok(await fails(driver, "update public.load_tickets set volume_m3=99, updated_at=now() where id=$1", [lt1]) === 'nochange', 'an approved ticket is locked for the driver');
  await as(admin, () => q("insert into public.customer_rates (customer, is_default, rate_hour) values (null, true, 120)"));
  ok((await one("select customer_key from public.customer_rates where not is_default")).customer_key === 'acme oil', 'customer rates are matched on the trimmed, lower-case name');
  ok(await fails(admin, "insert into public.customer_rates (customer, rate_m3) values ('ACME OIL', 1)") === '23505', 'one rate row per customer (ignoring case / spaces)');
  ok(await fails(admin, "insert into public.customer_rates (customer, is_default) values (null, true)") === '23505', 'only one default rate row');
  ok(await fails(admin, "insert into public.customer_rates (customer, basis) values ('X', 'weekly')") === '23514', 'billing basis is checked');
  ok(await fails(admin, "insert into public.customer_rates (customer, rate_m3) values ('Y', -1)") === '23514', 'negative rates are refused');
  ok((await as(driver, () => q('select * from public.customer_rates'))).rowCount === 0, 'drivers cannot read customer rates');
  ok(await fails(driver, "insert into public.customer_rates (customer, rate_m3) values ('Mine', 99)") === '42501', 'drivers cannot add customer rates');
  ok(await fails(driver, "update public.customer_rates set rate_m3 = 1, updated_at = now()") === 'nochange', 'drivers cannot change customer rates');
  ok(await fails(driver, "delete from public.customer_rates") === 'nochange', 'drivers cannot delete customer rates');
  ok((await as(stranger, () => q('select * from public.customer_rates'))).rowCount === 0, 'disabled users cannot read customer rates');
  await as(admin, () => q("insert into public.load_ticket_rates (id, source, basis, rate_m3) values ($1, 'approved', 'm3', 12.5)", [lt1]));
  ok((await as(driver, () => q('select * from public.load_ticket_rates'))).rowCount === 0, "drivers cannot read the rates locked onto their own ticket");
  ok(await fails(driver, "insert into public.load_ticket_rates (id, source) values ($1, 'override')", [lt1]) === '42501', 'drivers cannot set rates on a ticket');
  ok((await as(admin, () => q('select * from public.load_ticket_rates'))).rowCount === 1, 'admin reads ticket rates');
  await as(admin, () => q("update public.load_tickets set status='submitted', updated_at=now() where id=$1", [lt1]));
  await as(driver, () => q("update public.load_tickets set wait_hours = 1.5, chain_ups = 2, updated_at = now() where id = $1", [lt1]));
  ltr = await one('select wait_hours, chain_ups from public.load_tickets where id=$1', [lt1]);
  ok(Number(ltr.wait_hours) === 1.5 && ltr.chain_ups === 2, 'drivers record wait hours and chain-ups on their ticket');
  ok(await fails(admin, "update public.load_tickets set chain_ups = 21, updated_at=now() where id=$1", [lt1]) === '23514', 'chain-ups are limited to 0-20');
  ok(await fails(admin, "update public.load_tickets set wait_hours = 50, updated_at=now() where id=$1", [lt1]) === '23514', 'wait hours are limited to 0-48');
  const cols = (await q("select column_name from information_schema.columns where table_name='load_tickets' and (column_name like '%rate%' or column_name like '%amount%' or column_name like '%price%' or column_name like '%total%')")).rows;
  ok(cols.length === 0, 'no rate or dollar columns on load_tickets (drivers can select every column of their tickets)');
  // billing basis: the main charge rate must be set (wait / chain-up alone is not enough)
  const ltB = '7a000000-0000-4000-8000-00000000000b';
  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_wait, chainup_charge) values ('Both Wait Only', 'both', 80, 50)"));
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, volume_m3, hours, wait_hours) values ($1,$2,current_date,'Both Wait Only',10,2,1)", [ltB, driver]));
  ok(await fails(admin, "update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltB]) === '23514', 'both-basis with only a wait / chain-up rate cannot be approved');
  await as(admin, () => q("update public.customer_rates set rate_m3=10, updated_at=now() where customer_key='both wait only'"));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltB]));
  ok((await one('select status from public.load_tickets where id=$1', [ltB])).status === 'approved', 'both-basis can be approved once a $/m³ rate is set');
  const ltH = '7a000000-0000-4000-8000-00000000000c';
  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_m3) values ('Hourly Empty', 'hourly', 10)"));
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer) values ($1,$2,current_date,'Hourly Empty')", [ltH, driver]));
  ok(await fails(admin, "update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltH]) === '23514', 'hourly basis cannot be approved with only a $/m³ rate');
  await as(admin, () => q("update public.customer_rates set rate_hour=90, updated_at=now() where customer_key='hourly empty'"));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltH]));
  ok((await one('select status from public.load_tickets where id=$1', [ltH])).status === 'approved', 'hourly basis can be approved once a $/hour rate is set');
  const ltD = '7a000000-0000-4000-8000-00000000000d';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer) values ($1,$2,current_date,'Someone New')", [ltD, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltD]));
  ok((await one('select status from public.load_tickets where id=$1', [ltD])).status === 'approved', 'a customer with no row of their own can be approved on the default rate');
  const ltDefM3 = '7a000000-0000-4000-8000-000000000021';
  await as(admin, () => q("update public.customer_rates set rate_m3=41, rate_hour=null, basis='m3', updated_at=now() where is_default"));
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, volume_m3) values ($1,$2,current_date,'No Lane Co',30)", [ltDefM3, driver]));
  ok(await fails(admin, "update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltDefM3]) === '23514', 'a default per-m³ rate is not used to approve a ticket with no lane or customer rate');
  await as(admin, () => q("update public.customer_rates set rate_m3=null, rate_hour=120, basis='hourly', updated_at=now() where is_default"));
  const ltO = '7a000000-0000-4000-8000-00000000000e';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer) values ($1,$2,current_date,'No Row Co')", [ltO, driver]));
  await as(admin, () => q("insert into public.load_ticket_rates (id, source, basis, rate_m3) values ($1,'override','m3',8)", [ltO]));
  await as(admin, () => q("update public.customer_rates set rate_hour=null, deleted=true, updated_at=now() where is_default"));
  await as(admin, () => q("update public.load_tickets set status='submitted', updated_at=now() where id=$1", [ltD]));
  ok(await fails(admin, "update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltD]) === '23514', 'without a default, a customer with no rate cannot be approved');
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltO]));
  ok((await one('select status from public.load_tickets where id=$1', [ltO])).status === 'approved', 'special rates on the ticket are enough to approve, even with no customer or default rate');
  ok(await fails(admin, "update public.customer_rates set fsc_type='weekly', updated_at=now() where not is_default") === '23514', 'FSC type is checked');
  await as(admin, () => q("update public.customer_rates set fsc_type='percent', fsc_value=8, fsc_effective='2026-11-01', other_charges='[{\"name\":\"Disposal\",\"amount\":5,\"unit\":\"m3\",\"auto\":true}]'::jsonb, source='sheet', confidence='known', updated_at=now() where customer_key='acme oil'"));
  ok((await one("select fsc_type, fsc_value::float, other_charges->0->>'name' n from public.customer_rates where customer_key='acme oil'")).n === 'Disposal', 'customer rates store FSC and other charges');
  ok(await fails(admin, "update public.customer_rates set other_charges='{}'::jsonb, updated_at=now() where customer_key='acme oil'") === '23514', 'other charges must be a JSON array');
  ok(await fails(admin, "update public.customer_rates set confidence='maybe', updated_at=now() where customer_key='acme oil'") === '23514', 'confidence is known or unknown');
  const ltF = '7a000000-0000-4000-8000-00000000000f';
  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_wait, fsc_type, fsc_value) values ('FSC Only', 'both', 80, 'percent', 10)"));
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer) values ($1,$2,current_date,'FSC Only')", [ltF, driver]));
  ok(await fails(admin, "update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltF]) === '23514', 'a fuel surcharge or wait rate alone is not enough to approve a ticket');

  ok(await fails(null, 'select * from public.lane_rates') === '42501', 'anon has no access to lane_rates');
  ok(await fails(null, 'select * from public.customer_axle_rates') === '42501', 'anon has no access to customer_axle_rates');
  ok((await as(driver, () => q('select * from public.lane_rates'))).rowCount === 0, 'drivers cannot read lane rates');
  ok((await as(driver, () => q('select * from public.customer_axle_rates'))).rowCount === 0, 'drivers cannot read per-axle rates');
  ok(await fails(driver, "insert into public.lane_rates (customer, to_location, basis, rate_m3) values ('X','Y','m3',1)") === '42501', 'drivers cannot add lanes');

  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_hour, rate_wait) values ('Whitecap Resources Inc', 'hourly', 205, 150)"));
  await as(admin, () => q("insert into public.lane_rates (customer, to_location, basis, rate_m3, source, confidence) values ('Whitecap Resources Inc', '5-9', 'm3', 41, 'Owner + card', 'known')"));
  const hints = await as(driver, () => q('select * from public.lane_location_hints where not deleted'));
  ok(hints.rowCount >= 1 && hints.rows.some(h => /5-9/i.test(h.to_location)) && hints.rows[0].rate_m3 === undefined, 'drivers can read lane location hints (place names only, no dollar columns)');

  const ltLane = '7a000000-0000-4000-8000-000000000010';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, to_location) values ($1,$2,current_date,'Whitecap Resources Inc','5-9')", [ltLane, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltLane]));
  ok((await one('select status from public.load_tickets where id=$1', [ltLane])).status === 'approved', 'a matching volume lane is enough to approve even when the customer card is hourly-only');

  const ltCard = '7a000000-0000-4000-8000-000000000011';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, to_location) values ($1,$2,current_date,'Whitecap Resources Inc','Battery')", [ltCard, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltCard]));
  ok((await one('select status from public.load_tickets where id=$1', [ltCard])).status === 'approved', 'a Whitecap ticket that does not match the 5-9 lane can be approved on the hourly card');

  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_hour) values ('Axle Co', 'hourly', 100)"));
  await as(admin, () => q("insert into public.customer_axle_rates (customer, axles, basis, rate_hour) values ('Axle Co', 8, 'hourly', 180)"));
  await as(admin, () => q("insert into public.lane_rates (customer, to_location, basis, rate_m3) values ('Axle Co', 'Plant', 'm3', 40)"));
  await as(admin, () => q("insert into public.lane_rates (customer, to_location, axles, basis, rate_m3) values ('Axle Co', 'Plant', 8, 'm3', 55)"));
  ok(await fails(admin, "insert into public.lane_rates (customer, to_location, axles, basis, rate_m3) values ('Axle Co', 'Plant', 8, 'm3', 1)") === '23505', 'one lane per customer, from/to and axle count');

  const ltAx = '7a000000-0000-4000-8000-000000000012';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, to_location, axles) values ($1,$2,current_date,'Axle Co','Plant',8)", [ltAx, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltAx]));
  ok((await one('select status from public.load_tickets where id=$1', [ltAx])).status === 'approved', 'lane + axles is a valid main rate for approval');

  const ltAxCard = '7a000000-0000-4000-8000-000000000013';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, to_location, axles) values ($1,$2,current_date,'Axle Co','Elsewhere',8)", [ltAxCard, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltAxCard]));
  ok((await one('select status from public.load_tickets where id=$1', [ltAxCard])).status === 'approved', 'a customer per-axle rate is enough to approve when no lane matches');

  ok(await fails(admin, "update public.units set axles=0, updated_at=now()") === '23514', 'unit axle counts must be 1–20');
  ok(await fails(admin, "update public.load_tickets set axles=99, updated_at=now() where id=$1", [ltAx]) === '23514', 'ticket axle counts must be 1–20');

  // ---------- Kelt alias + LSD padding in the matcher ----------
  ok((await one("select public.rate_loc_key('14-29-074-8W6') k")).k === '14-29-074-08w6', 'rate_loc_key pads a complete LSD meridian');
  ok((await one("select public.rate_loc_key('11-31-73-8w6') k")).k === '11-31-073-08w6', 'rate_loc_key pads township and meridian');
  ok((await one("select public.rate_loc_key('11-31') k")).k === '11-31', 'rate_loc_key keeps a two-part short (padded only as needed)');
  ok((await one("select public.rate_loc_key('1-14') k")).k === '01-14', 'rate_loc_key pads a two-part short LSD');
  ok((await one("select public.rate_loc_key('5-9') k")).k === '05-09', 'rate_loc_key pads a two-part short');
  ok((await one("select public.rate_loc_match('11-31','11-31-073-08W6') m")).m === true, 'rate_loc_match: 11-31 matches 11-31-073-08W6');
  ok((await one("select public.rate_loc_match('1-14','01-14-072-08W6') m")).m === true, 'rate_loc_match: 1-14 matches 01-14-072-08W6');
  ok((await one("select public.rate_loc_match('11-31-73-8w6','11-31-073-08W6') m")).m === true, 'rate_loc_match: unpadded complete LSD matches the padded form');
  ok((await one("select public.rate_loc_match('1-14-72-8w6','01-14-072-08W6') m")).m === true, 'rate_loc_match: 1-14-72-8w6 matches 01-14-072-08W6');
  ok((await one("select public.rate_loc_match('12-08','11-31-073-08W6') m")).m === false, 'rate_loc_match does not match a different LSD prefix');
  ok((await one("select public.rate_customer_key('Kelt') k")).k === 'kelt exploration', 'rate_customer_key maps Kelt to Kelt Exploration');
  ok((await one("select public.rate_customer_key('Kelt Exploration Ltd') k")).k === 'kelt exploration', 'rate_customer_key strips Ltd so the canonical name matches the short name');
  ok((await one("select public.rate_customer_key('kelt exploration') k")).k === 'kelt exploration', 'rate_customer_key leaves the already-stripped Kelt name alone');
  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge) values ('Kelt Exploration Ltd', 'both', 215, 150, 100)"));
  await as(admin, () => q("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3, notes) values ('Kelt Exploration Ltd', '11-31-073-08W6', '01-14-072-08W6', 'm3', 24, 'WATER')"));
  const ltKelt = '7a000000-0000-4000-8000-000000000020';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, from_location, to_location, volume_m3, axles) values ($1,$2,current_date,'Kelt','11-31-73-8w6','1-14-72-8w6',28,6)", [ltKelt, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltKelt]));
  ok((await one('select status from public.load_tickets where id=$1', [ltKelt])).status === 'approved', 'a Kelt ticket with a short-written complete LSD matches the Kelt Exploration Ltd padded lane and can be approved');
  const ltKeltShort = '7a000000-0000-4000-8000-000000000022';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, from_location, to_location, volume_m3, axles) values ($1,$2,current_date,'Kelt','11-31','1-14',28,6)", [ltKeltShort, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltKeltShort]));
  ok((await one('select status from public.load_tickets where id=$1', [ltKeltShort])).status === 'approved', 'a Kelt ticket written as 11-31 → 1-14 matches the 11-31-073-08W6 → 01-14-072-08W6 lane and can be approved');
  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_m3, rate_wait, chainup_charge) values ('Kelt', 'm3', 24, 150, 100)"));
  const ltKeltCard = '7a000000-0000-4000-8000-000000000023';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, from_location, to_location, volume_m3, axles) values ($1,$2,current_date,'Kelt','Plant A','Plant B',28,6)", [ltKeltCard, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltKeltCard]));
  ok((await one('select status from public.load_tickets where id=$1', [ltKeltCard])).status === 'approved', 'a ticket and a rate card both named Kelt still match (the alias does not hide a Kelt card)');
  ok((await one("select public.rate_customer_key('Whitecap') k")).k === 'whitecap resources', 'rate_customer_key maps Whitecap to Whitecap Resources');
  ok((await one("select public.rate_customer_key('Whitecap Resources Inc') k")).k === 'whitecap resources', 'rate_customer_key strips Inc so the Whitecap canonical name matches the short name');
  ok((await one("select public.rate_customer_key('whitecap resources') k")).k === 'whitecap resources', 'rate_customer_key leaves the already-stripped Whitecap name alone');
  const ltWhitecap = '7a000000-0000-4000-8000-000000000024';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, from_location, to_location, volume_m3, axles) values ($1,$2,current_date,'Whitecap','Aquaterra','5-9-64-4w6',30,6)", [ltWhitecap, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltWhitecap]));
  ok((await one('select status, customer from public.load_tickets where id=$1', [ltWhitecap])).status === 'approved', 'a Whitecap ticket Aquaterra → 5-9-64-4w6 matches the Whitecap Resources Inc 5-9 lane and can be approved');
  ok((await one('select customer from public.load_tickets where id=$1', [ltWhitecap])).customer === 'Whitecap', 'the approved Whitecap ticket keeps the customer name Whitecap (not renamed)');

  // ---------- short names and abbreviations match the full card name ----------
  const pairs = [
    ['Arc', 'ARC Resources Ltd', 'arc resources'],
    ['ARC Resources', 'ARC Resources Ltd', 'arc resources'],
    ['CNRL', 'Canadian Natural Resources Ltd (CNRL)', 'canadian natural resources'],
    ['Advantage', 'Advantage Energy Ltd', 'advantage energy'],
    ['Alta Gas', 'AltaGas Ltd', 'altagas'],
    ['Cenovus', 'Cenovus Energy Inc', 'cenovus energy'],
    ['Ovintiv', 'Ovintiv Canada ULC', 'ovintiv canada'],
    ['Prairie West', 'Prairie West Ventures Ltd', 'prairie west ventures']
  ];
  for (const [short, full, key] of pairs) {
    const gotShort = (await one('select public.rate_customer_key($1) k', [short])).k;
    const gotFull = (await one('select public.rate_customer_key($1) k', [full])).k;
    ok(gotShort === key, 'rate_customer_key maps ' + short + ' to ' + key + ' (got ' + gotShort + ')');
    ok(gotFull === key, 'rate_customer_key maps ' + full + ' to the same key as ' + short + ' (got ' + gotFull + ')');
    ok(gotShort === gotFull, 'rate_customer_key: ticket name ' + short + ' matches card ' + full);
  }
  ok((await one("select public.rate_customer_key('ARC Resources, Ltd.') k")).k === 'arc resources', 'rate_customer_key strips punctuation and Ltd');
  ok((await one("select public.rate_customer_key('acme oil') k")).k === 'acme oil', 'rate_customer_key leaves an unknown name as the trimmed lower-case form');
  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_hour, rate_wait) values ('ARC Resources Ltd', 'hourly', 197.12, 150)"));
  const ltArc = '7a000000-0000-4000-8000-000000000025';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, hours) values ($1,$2,current_date,'Arc',6.5)", [ltArc, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltArc]));
  ok((await one('select status, customer from public.load_tickets where id=$1', [ltArc])).status === 'approved', 'an Arc ticket matches the ARC Resources Ltd card and can be approved');
  ok((await one('select customer from public.load_tickets where id=$1', [ltArc])).customer === 'Arc', 'the approved Arc ticket keeps the customer name Arc (not renamed)');
  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge) values ('Canadian Natural Resources Ltd (CNRL)', 'hourly', 185, 150, 100)"));
  const ltCnrl = '7a000000-0000-4000-8000-000000000026';
  await as(admin, () => q("insert into public.load_tickets (id, driver_id, ticket_date, customer, hours, wait_hours) values ($1,$2,current_date,'CNRL',9,2)", [ltCnrl, driver]));
  await as(admin, () => q("update public.load_tickets set status='approved', updated_at=now() where id=$1", [ltCnrl]));
  ok((await one('select status, customer from public.load_tickets where id=$1', [ltCnrl])).status === 'approved', 'a CNRL ticket matches the Canadian Natural Resources Ltd (CNRL) card and can be approved');
  ok((await one('select customer from public.load_tickets where id=$1', [ltCnrl])).customer === 'CNRL', 'the approved CNRL ticket keeps the customer name CNRL (not renamed)');

  // ---------- delete employee: history is kept with a stored name ----------
  await as(admin, () => q("insert into public.invites(email, full_name, role, invited_by) values ('gone@anarchy.ca','Gone Person','employee',$1)", [admin]));
  const gone = await mkUser('gone@anarchy.ca', 'ignored');
  ok((await prof(gone)).active && (await prof(gone)).full_name === 'Gone Person', 'throwaway employee is active from the invite');
  const goneLt = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', goneInsp = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', goneInc = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await as(gone, () => q("insert into public.load_tickets (id, driver_id, ticket_date, ticket_number, unit_id, customer, volume_m3) values ($1,$2,'2026-12-02','GONE-1',$3,'Test Oil',12.5)", [goneLt, gone, ltUnit]));
  await as(gone, () => q("insert into public.inspections(id, kind, unit_id, driver_id, driver_name, items, result, certified) values ($1,'pre_trip',$2,$3,'Gone Person','[]','ok',true)", [goneInsp, ltUnit, gone]));
  await as(gone, () => q("insert into public.maintenance_logs(unit_id, entry_type, date, work_done, created_by) values ($1,'note','2026-12-02','GONE LOG',$2)", [ltUnit, gone]));
  await as(gone, () => q("insert into public.incidents(id, reported_by, occurred_at, description, worker_ids) values ($1,$2,now(),'GONE INCIDENT', array[$2]::uuid[])", [goneInc, gone]));
  await as(gone, () => q("insert into public.hazard_assessments(id, worker_id, job, hazards, signer_name) values (gen_random_uuid(),$1,'GONE FLHA','[]','Gone Person')", [gone]));
  await as(admin, () => q("update public.units set driver_id=$1, updated_at=now() where id=$2", [gone, ltUnit]));
  ok(await fails(gone, "delete from public.profiles where id=$1", [gone]) === 'nochange', 'an employee cannot delete a profile');
  // postgres superuser (this client) is used below; role-based last-admin guard:
  let lastAdminCode = null;
  try { await q('delete from auth.users where id=$1', [admin]); } catch (e) { lastAdminCode = e.code || e.message; }
  ok(lastAdminCode === 'P0001' || /last active admin/i.test(String(lastAdminCode)), 'the last active admin cannot be deleted (got ' + lastAdminCode + ')');
  ok((await q('select count(*)::int c from public.profiles where id=$1', [admin])).rows[0].c === 1, 'the last admin profile is still there');
  await q('delete from auth.users where id=$1', [gone]);
  ok((await q('select count(*)::int c from public.profiles where id=$1', [gone])).rows[0].c === 0, 'throwaway employee profile is removed');
  ok((await q('select count(*)::int c from auth.users where id=$1', [gone])).rows[0].c === 0, 'throwaway employee login is removed');
  const keptLt = (await q('select ticket_number, driver_id, driver_name, deleted from public.load_tickets where id=$1', [goneLt])).rows[0];
  ok(keptLt && keptLt.ticket_number === 'GONE-1' && keptLt.driver_id == null && keptLt.driver_name === 'Gone Person' && keptLt.deleted === false, 'load ticket is kept with the stored driver name after the employee is deleted');
  const keptInsp = (await q('select driver_id, driver_name, deleted from public.inspections where id=$1', [goneInsp])).rows[0];
  ok(keptInsp && keptInsp.driver_id == null && keptInsp.driver_name === 'Gone Person' && keptInsp.deleted === false, 'pre-trip is kept with the stored driver name');
  const keptLog = (await q("select created_by, created_by_name, work_done from public.maintenance_logs where work_done='GONE LOG'")).rows[0];
  ok(keptLog && keptLog.created_by == null && keptLog.created_by_name === 'Gone Person', 'maintenance log is kept with the stored name');
  const keptInc = (await q('select reported_by, reported_by_name, description, worker_ids, worker_names from public.incidents where id=$1', [goneInc])).rows[0];
  ok(keptInc && keptInc.reported_by == null && keptInc.reported_by_name === 'Gone Person' && keptInc.description === 'GONE INCIDENT', 'incident is kept with the stored reporter name');
  const keptHz = (await q("select worker_id, signer_name, job from public.hazard_assessments where job='GONE FLHA'")).rows[0];
  ok(keptHz && keptHz.worker_id == null && keptHz.signer_name === 'Gone Person', 'FLHA is kept with the stored signer name');
  ok((await q('select driver_id from public.units where id=$1', [ltUnit])).rows[0].driver_id == null, 'the unit is no longer assigned to the deleted employee');

  // PST certificate type renamed to CSO; employees cannot change required tickets
  ok(await fails(driver, "update public.settings set required_tickets = array['H2S Alive']") === 'nochange', 'employee cannot change which tickets are required (RLS)');
  const pstId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await as(admin, () => q("insert into public.tickets(id, worker_id, ticket_type, expires_on) values ($1,$2,'Petroleum Safety Training (PST)', current_date + 200)", [pstId, driver]));
  await as(admin, () => q("update public.settings set required_tickets = array['TDG (Transportation of Dangerous Goods)','Petroleum Safety Training (PST)']"));
  await q(`update public.tickets
             set ticket_type = 'Common Safety Orientation (CSO)', updated_at = now(), synced_at = now()
           where ticket_type in ('Petroleum Safety Training (PST)', 'Petroleum Safety Training', 'PST')`);
  await q(`update public.settings
             set required_tickets = (
                   select coalesce(array_agg(x.n order by x.ord), '{}'::text[])
                     from (
                       select min(ord) as ord,
                              case when typ in ('Petroleum Safety Training (PST)', 'Petroleum Safety Training', 'PST')
                                   then 'Common Safety Orientation (CSO)' else typ end as n
                         from unnest(coalesce(required_tickets, '{}'::text[])) with ordinality as u(typ, ord)
                        group by 2
                     ) x
                 ),
                 updated_at = now(), synced_at = now()
           where required_tickets is not null
             and required_tickets && array['Petroleum Safety Training (PST)', 'Petroleum Safety Training', 'PST']::text[]`);
  ok((await q('select ticket_type from public.tickets where id=$1', [pstId])).rows[0].ticket_type === 'Common Safety Orientation (CSO)', 'stored PST tickets are renamed to Common Safety Orientation (CSO)');
  const req = (await q('select required_tickets from public.settings')).rows[0].required_tickets;
  ok(Array.isArray(req) && req.includes('Common Safety Orientation (CSO)') && !req.some(t => /PST|Petroleum Safety Training/.test(t)) && req.includes('TDG (Transportation of Dangerous Goods)'), 'required_tickets setting migrates PST to CSO and keeps the other types (' + JSON.stringify(req) + ')');

  const beforeHos = (await q("select required_tickets, synced_at from public.settings")).rows[0];
  await q(`update public.settings
             set required_tickets = coalesce(required_tickets, '{}'::text[]) || array['Hours of Service (HOS)']::text[],
                 updated_at = now(),
                 synced_at = now()
           where not (coalesce(required_tickets, '{}'::text[]) @> array['Hours of Service (HOS)']::text[])`);
  const afterHos = (await q("select required_tickets, synced_at from public.settings")).rows[0];
  ok(Array.isArray(afterHos.required_tickets) && afterHos.required_tickets.includes('Hours of Service (HOS)') && afterHos.required_tickets.includes('Common Safety Orientation (CSO)') && afterHos.required_tickets.includes('TDG (Transportation of Dangerous Goods)'), 'fleet_19 adds Hours of Service (HOS) to required_tickets and keeps existing types (' + JSON.stringify(afterHos.required_tickets) + ')');
  ok(!beforeHos.required_tickets.includes('Hours of Service (HOS)') && new Date(afterHos.synced_at) >= new Date(beforeHos.synced_at), 'fleet_19 appends HOS and bumps settings.synced_at so devices pick up the change');
  await q(`update public.settings
             set required_tickets = coalesce(required_tickets, '{}'::text[]) || array['Hours of Service (HOS)']::text[],
                 updated_at = now(),
                 synced_at = now()
           where not (coalesce(required_tickets, '{}'::text[]) @> array['Hours of Service (HOS)']::text[])`);
  const afterHos2 = (await q("select required_tickets from public.settings")).rows[0].required_tickets;
  ok(afterHos2.filter(t => t === 'Hours of Service (HOS)').length === 1, 'fleet_19 is idempotent and does not add HOS twice');

  const loadId = (await q("select gen_random_uuid() as id")).rows[0].id;
  await as(admin, () => q("insert into public.tickets(id, worker_id, ticket_type, expires_on) values ($1,$2,'Load Securement (NSC Std 10)', current_date + 200)", [loadId, driver]));
  await as(admin, () => q("update public.settings set required_tickets = required_tickets || array['Load Securement (NSC Std 10)']::text[]"));
  await q(`update public.tickets
             set ticket_type = 'Load Securement / Weights & Dimensions', updated_at = now(), synced_at = now()
           where ticket_type in ('Load Securement (NSC Std 10)', 'Load Securement', 'NSC Std 10', 'NSC Standard 10', 'Weights & Dimensions', 'Weights and Dimensions')`);
  await q(`update public.settings
             set required_tickets = (
                   select coalesce(array_agg(x.n order by x.ord), '{}'::text[])
                     from (
                       select min(ord) as ord,
                              case when typ in ('Load Securement (NSC Std 10)', 'Load Securement', 'NSC Std 10', 'NSC Standard 10', 'Weights & Dimensions', 'Weights and Dimensions')
                                   then 'Load Securement / Weights & Dimensions' else typ end as n
                         from unnest(coalesce(required_tickets, '{}'::text[])) with ordinality as u(typ, ord)
                        group by 2
                     ) x
                 ),
                 updated_at = now(),
                 synced_at = now()
           where required_tickets is not null
             and required_tickets && array['Load Securement (NSC Std 10)', 'Load Securement', 'NSC Std 10', 'NSC Standard 10', 'Weights & Dimensions', 'Weights and Dimensions']::text[]`);
  ok((await q('select ticket_type from public.tickets where id=$1', [loadId])).rows[0].ticket_type === 'Load Securement / Weights & Dimensions', 'stored Load Securement (NSC Std 10) tickets are renamed to Load Securement / Weights & Dimensions');
  const reqLoad = (await q('select required_tickets from public.settings')).rows[0].required_tickets;
  ok(Array.isArray(reqLoad) && reqLoad.includes('Load Securement / Weights & Dimensions') && !reqLoad.includes('Load Securement (NSC Std 10)') && reqLoad.includes('Hours of Service (HOS)'), 'required_tickets migrates Load Securement (NSC Std 10) to Load Securement / Weights & Dimensions and keeps other types (' + JSON.stringify(reqLoad) + ')');

  const fs = require('fs'), path = require('path');
  const fleet25 = path.join(__dirname, '../supabase/fleet_25_commercial_vehicles_rename.sql');
  await q(fs.readFileSync(fleet25, 'utf8'));
  ok((await q('select ticket_type from public.tickets where id=$1', [loadId])).rows[0].ticket_type === 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'fleet_25 renames stored Load Securement tickets to Commercial Vehicles (Load Securement / Weights & Dimensions)');
  const reqCv = (await q('select required_tickets from public.settings')).rows[0].required_tickets;
  ok(Array.isArray(reqCv) && reqCv.includes('Commercial Vehicles (Load Securement / Weights & Dimensions)') && !reqCv.includes('Load Securement / Weights & Dimensions') && !reqCv.includes('Load Securement (NSC Std 10)') && reqCv.includes('Hours of Service (HOS)'), 'fleet_25 migrates required_tickets to Commercial Vehicles (Load Securement / Weights & Dimensions) and keeps other types (' + JSON.stringify(reqCv) + ')');
  await q(fs.readFileSync(fleet25, 'utf8'));
  const reqCv2 = (await q('select required_tickets from public.settings')).rows[0].required_tickets;
  ok(reqCv2.filter(t => t === 'Commercial Vehicles (Load Securement / Weights & Dimensions)').length === 1, 'fleet_25 is idempotent and does not add Commercial Vehicles twice');

  const workerRpc = await as(admin, () => q("select * from public.admin_create_worker('Pat Pending', 'employee')"));
  const pat = workerRpc.rows[0];
  ok(pat && pat.full_name === 'Pat Pending' && pat.role === 'employee' && pat.active === true && pat.email == null, 'admin_create_worker adds an active employee with no email');
  ok((await q('select email from auth.users where id=$1', [pat.id])).rows[0].email == null, 'the placeholder auth user has no email and no invite was sent');
  ok(await fails(driver, "select * from public.admin_create_worker('Nope', 'employee')"), 'employee cannot add a worker without an email');
  await as(admin, () => q("update public.profiles set email='pat-pending@anarchy.test' where id=$1", [pat.id]));
  ok((await q("select email from public.profiles where id=$1", [pat.id])).rows[0].email === 'pat-pending@anarchy.test', 'admin can add an email to a worker who was created without one');
  const pat2 = (await as(admin, () => q("select * from public.admin_create_worker('Other Pat', 'employee')"))).rows[0];
  const dupEmail = await fails(admin, "update public.profiles set email='pat-pending@anarchy.test' where id=$1", [pat2.id]);
  ok(dupEmail && dupEmail !== 'nochange' && dupEmail !== false, 'a second profile cannot reuse the same email (' + dupEmail + ')');


  // =====================================================================
  // ---------- wallet cards: RLS, guard, events, attachment, storage ----------
  // =====================================================================
  const wcDriver = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const wcSam = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  const wcAdminOwn = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
  const tkWallet = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
  const trWallet = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
  await as(admin, () => q("insert into public.tickets(id, worker_id, ticket_type, title, issued_on) values ($1,$2,'Hours of Service (HOS)','Hours of Service (HOS)', current_date)", [tkWallet, driver]));
  await as(admin, () => q("insert into public.training_records(id, worker_id, title, completed_on, source) values ($1,$2,'Company Orientation', current_date, 'manual')", [trWallet, driver]));
  await as(admin, () => q("insert into public.wallet_cards(id, worker_id, ticket_id, title, ticket_type, employer_file_path, preview_path, status, employer_signed_by, employer_signed_at, created_by) values ($1,$2,$3,'Alberta Hours of Service','Hours of Service (HOS)',$5,$6,'awaiting_driver',$4, now(), $4)", [wcDriver, driver, tkWallet, admin, 'wallet-cards/' + driver + '/' + wcDriver + '-employer.pdf', 'wallet-cards/' + driver + '/' + wcDriver + '-front.png']));
  await as(admin, () => q("insert into public.wallet_cards(id, worker_id, title, employer_file_path, status, employer_signed_by, employer_signed_at, created_by) values ($1,$2,'Company Orientation',$4,'awaiting_driver',$3, now(), $3)", [wcSam, sam, admin, 'wallet-cards/' + sam + '/' + wcSam + '-employer.pdf']));
  await as(admin, () => q("insert into public.wallet_cards(id, worker_id, title, employer_file_path, status, employer_signed_by, employer_signed_at, created_by) values ($1,$2,'Wildlife Awareness',$3,'awaiting_driver',$2, now(), $2)", [wcAdminOwn, admin, 'wallet-cards/' + admin + '/' + wcAdminOwn + '-employer.pdf']));
  ok((await as(admin, () => q("select count(*)::int n from public.wallet_cards"))).rows[0].n === 3, 'admin sees all wallet cards');
  ok((await as(driver, () => q("select id from public.wallet_cards order by title"))).rows.map(r => r.id).join() === wcDriver, "a driver can only read their own wallet cards");
  ok((await as(sam, () => q("select id from public.wallet_cards"))).rows.map(r => r.id).join() === wcSam, "another driver cannot read a coworker's wallet card");
  ok(await fails(driver, "insert into public.wallet_cards(worker_id, title, status) values ($1,'Nope','awaiting_driver')", [driver]) === '42501', 'a driver cannot insert wallet cards');
  const wcUpsert = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
  await as(admin, () => q("insert into public.wallet_cards(id, worker_id, title, employer_file_path, status, employer_signed_by, employer_signed_at, created_by) values ($1,$2,'TDG (Superseded)',$4,'awaiting_driver',$3, now(), $3)", [wcUpsert, driver, admin, 'wallet-cards/' + driver + '/' + wcUpsert + '-employer.pdf']));
  const upsertSql = "insert into public.wallet_cards(id, worker_id, title, status, driver_signed_by, driver_signed_at, driver_attested, signed_file_path, sha256, deleted, updated_at) values ($1,$2,'TDG (Superseded)','fully_signed',$2,now(),true,$3,$4,false,now()) on conflict (id) do update set status=excluded.status, driver_signed_by=excluded.driver_signed_by, driver_signed_at=excluded.driver_signed_at, driver_attested=excluded.driver_attested, signed_file_path=excluded.signed_file_path, sha256=excluded.sha256, updated_at=excluded.updated_at";
  ok(await fails(driver, upsertSql, [wcSam, sam, 'wallet-cards/' + sam + '/forged.pdf', 'forged']) === '42501', "a driver cannot upsert (sign) another driver's wallet card");
  ok((await q("select status from public.wallet_cards where id=$1", [wcSam])).rows[0].status === 'awaiting_driver', "the other driver's card stays awaiting after a forbidden upsert");
  await as(driver, () => q(upsertSql, [wcUpsert, driver, 'wallet-cards/' + driver + '/' + wcUpsert + '-signed.pdf', 'upsert-hash']));
  const upserted = (await q("select status, driver_signed_by, driver_attested, sha256 from public.wallet_cards where id=$1", [wcUpsert])).rows[0];
  ok(upserted.status === 'fully_signed' && upserted.driver_signed_by === driver && upserted.driver_attested && upserted.sha256 === 'upsert-hash', 'a driver can upsert to sign their own existing wallet card');
  ok(await fails(driver, "update public.wallet_cards set status='fully_signed', driver_signed_by=$2, driver_signed_at=now(), driver_attested=true, signed_file_path='x.pdf', sha256='abc' where id=$1", [wcSam, driver]), "a driver cannot sign another driver's wallet card");
  ok((await q("select status from public.wallet_cards where id=$1", [wcSam])).rows[0].status === 'awaiting_driver', "the other driver's card stays awaiting after a forbidden sign attempt");
  ok(await fails(admin, "update public.wallet_cards set status='fully_signed', driver_signed_by=$2, driver_signed_at=now(), driver_attested=true, signed_file_path='x.pdf', sha256='abc' where id=$1", [wcDriver, driver]), 'an admin cannot apply the worker-line signature for someone else');
  ok((await q("select status from public.wallet_cards where id=$1", [wcDriver])).rows[0].status === 'awaiting_driver', 'card stays awaiting after an admin tries to sign for the driver');
  await as(driver, () => q("update public.wallet_cards set title='Hacked', employer_signed_by=$2 where id=$1", [wcDriver, driver]));
  ok((await q("select title, employer_signed_by from public.wallet_cards where id=$1", [wcDriver])).rows[0].title === 'Alberta Hours of Service', 'a driver cannot change employer metadata on their card');
  await as(driver, () => q("update public.wallet_cards set status='fully_signed', driver_signed_by=$2, driver_signed_at=now(), driver_attested=true, signed_file_path=$3, sha256='deadbeef' where id=$1", [wcDriver, driver, 'wallet-cards/' + driver + '/' + wcDriver + '-signed.pdf']));
  const signed = (await q("select status, driver_signed_by, driver_attested, sha256 from public.wallet_cards where id=$1", [wcDriver])).rows[0];
  ok(signed.status === 'fully_signed' && signed.driver_signed_by === driver && signed.driver_attested && signed.sha256 === 'deadbeef', 'the worker can sign their own awaiting card');
  // the app uploads the signed PDF before the card row; the guard only locks a signature whose file is really in storage
  await as(driver, () => q("insert into storage.objects(bucket_id, name, owner) values ('safety-files',$1,$2)", ['wallet-cards/' + driver + '/' + wcDriver + '-signed.pdf', driver]));
  const ev = (await q("select event, actor_id, sha256 from public.wallet_card_events where wallet_card_id=$1 order by at", [wcDriver])).rows;
  ok(ev.length === 2 && ev[0].event === 'employer_stamped' && ev[0].actor_id === admin && ev[1].event === 'driver_signed' && ev[1].actor_id === driver && ev[1].sha256 === 'deadbeef', 'append-only events record employer stamp and driver signature');
  const attached = (await q("select file_paths from public.tickets where id=$1", [tkWallet])).rows[0].file_paths;
  ok(Array.isArray(attached) && attached.includes('wallet-cards/' + driver + '/' + wcDriver + '-signed.pdf'), 'signing attaches the signed PDF to the linked ticket');
  ok(await fails(driver, "insert into public.wallet_card_events(wallet_card_id, event, actor_id) values ($1,'driver_signed',$2)", [wcSam, driver]) === '42501', 'clients cannot insert wallet card events');
  ok(await fails(admin, "insert into public.wallet_card_events(wallet_card_id, event, actor_id) values ($1,'driver_signed',$2)", [wcSam, admin]) === '42501', 'even admins cannot forge wallet card events');
  await as(admin, () => q("update public.wallet_cards set status='awaiting_driver' where id=$1", [wcDriver]));
  ok((await q("select status, sha256 from public.wallet_cards where id=$1", [wcDriver])).rows[0].status === 'fully_signed' && (await q("select sha256 from public.wallet_cards where id=$1", [wcDriver])).rows[0].sha256 === 'deadbeef', 'an already-signed card cannot be reverted to awaiting_driver');
  await as(admin, () => q("update public.wallet_cards set status='fully_signed', driver_signed_by=$1, driver_signed_at=now(), driver_attested=true, signed_file_path=$3, sha256='own' where id=$2", [admin, wcAdminOwn, 'wallet-cards/' + admin + '/' + wcAdminOwn + '-signed.pdf']));
  ok((await q("select status from public.wallet_cards where id=$1", [wcAdminOwn])).rows[0].status === 'fully_signed', 'an admin can sign the worker line on their own wallet card');
  ok(await fails(driver, "insert into storage.objects(bucket_id, name, owner) values ('safety-files',$1,$2)", ['wallet-cards/' + sam + '/x.pdf', driver]) === '42501', "a driver cannot upload under another worker's wallet-cards prefix");
  ok(true, 'a driver can upload a signed PDF under their own wallet-cards prefix (done above, before the card was signed)');
  await as(admin, () => q("insert into storage.objects(bucket_id, name, owner) values ('safety-files',$1,$2)", ['wallet-cards/' + sam + '/employer.pdf', admin]));
  ok(true, 'an admin can upload an employer PDF under any worker prefix');
  ok((await as(sam, () => q("select name from storage.objects where name like 'wallet-cards/%'"))).rows.some(r => r.name.startsWith('wallet-cards/' + sam)), "a worker can read their own wallet-cards files");
  ok(!(await as(driver, () => q("select name from storage.objects where name like $1", ['wallet-cards/' + sam + '%']))).rowCount, "a driver cannot read another worker's wallet-cards files");
  ok((await as(admin, () => q("select count(*)::int n from storage.objects where name like 'wallet-cards/%'"))).rows[0].n >= 2, 'admin can read all wallet-cards files');

  // ---------- fleet_42: signed-but-no-file cards can be signed again; admin reset ----------
  const sp = n => 'wallet-cards/' + sam + '/' + wcSam + n;
  const signSql = "update public.wallet_cards set status='fully_signed', driver_signed_by=$2, driver_signed_at=now(), driver_attested=true, signed_file_path=$3, sha256=$4 where id=$1";
  ok((await q("select public.wallet_signed_file_exists($1) e", [sp('-signed.pdf')])).rows[0].e === false, 'wallet_signed_file_exists is false for a file that is not in storage');
  await as(sam, () => q(signSql, [wcSam, sam, sp('-signed.pdf'), 'first']));   // status flipped but the file never arrived
  ok((await q("select status, sha256 from public.wallet_cards where id=$1", [wcSam])).rows[0].sha256 === 'first', 'a card can be marked signed with its file missing (the live bug state)');
  await as(sam, () => q(signSql, [wcSam, sam, sp('-signed-k2.pdf'), 'second']));   // signs again
  const resigned = (await q("select status, sha256, signed_file_path from public.wallet_cards where id=$1", [wcSam])).rows[0];
  ok(resigned.status === 'fully_signed' && resigned.sha256 === 'second' && resigned.signed_file_path === sp('-signed-k2.pdf'), 'a signed card whose signed file is missing can be signed again');
  const ev2 = (await q("select event, notes from public.wallet_card_events where wallet_card_id=$1 and event='driver_signed' order by at", [wcSam])).rows;
  ok(ev2.length === 2 && /again/.test(ev2[1].notes), 're-signing writes a second driver_signed audit event');
  await as(sam, () => q("insert into storage.objects(bucket_id, name, owner) values ('safety-files',$1,$2)", [sp('-signed-k2.pdf'), sam]));
  await as(sam, () => q(signSql, [wcSam, sam, sp('-signed-k3.pdf'), 'third']));
  ok((await q("select sha256 from public.wallet_cards where id=$1", [wcSam])).rows[0].sha256 === 'second', 'once the signed file is in storage the signature is locked again');
  ok(await fails(sam, "select public.wallet_card_reset($1, 'x')", [wcSam]), 'a driver cannot reset a wallet card');
  ok(await fails(driver, "select public.wallet_card_reset($1, 'x')", [wcSam]), "another driver cannot reset someone's wallet card");
  await as(admin, () => q("select public.wallet_card_reset($1, 'test reset')", [wcSam]));
  const reset = (await q("select status, signed_file_path, sha256, driver_signed_at, driver_attested from public.wallet_cards where id=$1", [wcSam])).rows[0];
  ok(reset.status === 'awaiting_driver' && !reset.signed_file_path && !reset.sha256 && !reset.driver_signed_at && !reset.driver_attested, 'an admin can reset a card back to awaiting the driver');
  ok((await q("select count(*)::int n from storage.objects where name=$1", [sp('-signed-k2.pdf')])).rows[0].n === 1, 'a reset keeps the old signed file in storage');
  const rev = (await q("select event, notes from public.wallet_card_events where wallet_card_id=$1 order by at, event", [wcSam])).rows.filter(r => r.event === 'signature_reset');
  ok(rev.length === 1 && /test reset/.test(rev[0].notes), 'a reset is written to the audit trail');
  await as(sam, () => q(signSql, [wcSam, sam, sp('-signed-k4.pdf'), 'fourth']));
  ok((await q("select status, sha256 from public.wallet_cards where id=$1", [wcSam])).rows[0].sha256 === 'fourth', 'the driver can sign again after a reset');
  ok(await fails(admin, signSql, [wcSam, admin, sp('-signed-k5.pdf'), 'admin']), "an admin still cannot sign the worker line for the driver (also after a reset)");

  await db.end();
  console.log(`\nALL ${passed} SQL CHECKS PASSED`);

})().catch(e => { console.error(e); process.exit(1); });
