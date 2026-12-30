// SQL / RLS test for shop inventory (fleet_65, sample): admin-only tables; a driver and a lease admin read 0 rows;
// costs stay in a separate admin-only table; receipts live under safety-files inventory/<id>/ which drivers cannot read.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-shop-inventory.js
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q("truncate public.shop_inventory_costs, public.shop_inventory, public.work_order_costs, public.work_orders, public.units, public.invites, public.profiles cascade; delete from auth.users");
  async function as(uid, fn) {
    await q('begin');
    try {
      if (uid) { await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated'); }
      else { await q("select set_config('request.jwt.claims', '{\"role\":\"anon\"}', true)"); await q('set local role anon'); }
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const fails = async (uid, sql, params) => { try { const r = await as(uid, () => q(sql, params)); return r.rowCount === 0 ? 'nochange' : false; } catch (e) { return e.code || e.message; } };
  const mkUser = async (email, name) => (await q("insert into auth.users(email, raw_user_meta_data) values ($1, jsonb_build_object('full_name', $2::text)) returning id", [email, name])).rows[0].id;
  const admin = await mkUser('admin@anarchy.test', 'Example Admin');
  const driver = await mkUser('driver@anarchy.test', 'Example Driver');
  const lease = await mkUser('lease@anarchy.test', 'Example Lease');
  await q("update public.profiles set role='admin', active=true where id=$1", [admin]);
  await q("update public.profiles set role='employee', active=true where id=$1", [driver]);
  await q("update public.profiles set role='employee', active=true, lease_operator=true, lease_admin=true where id=$1", [lease]);

  const mig = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_65_shop_inventory.sql'), 'utf8');
  await q(mig); await q(mig);
  ok(/create table if not exists public\.shop_inventory/.test(mig) && /create table if not exists public\.shop_inventory_costs/.test(mig), 'the migration adds shop_inventory and shop_inventory_costs');
  ok(!/drop table|alter table public\.(units|work_orders|load_ticket)/i.test(mig), 'the migration does not drop tables or change units / work orders / rates');
  ok((await q("select count(*)::int n from information_schema.tables where table_schema='public' and table_name in ('shop_inventory','shop_inventory_costs')")).rows[0].n === 2, 'both inventory tables exist after running the migration twice');
  ok(!(await q("select 1 from information_schema.columns where table_schema='public' and table_name='shop_inventory' and column_name in ('unit_cost','gst','extra_fees','total','price')")).rowCount, 'shop_inventory itself has NO cost columns');

  const unit = (await q("insert into public.units (unit_number, type) values ('T-101','truck') returning id")).rows[0].id;
  const wo = (await as(admin, () => q("insert into public.work_orders (wo_number, unit_id, shop, other_items) values (1, $1, 'In-house', array['PSV']) returning id", [unit]))).rows[0].id;

  const item = (await as(admin, () => q("insert into public.shop_inventory (item, serial, qty, supplier, invoice_number, purchase_date, location, notes, status) values ($1,$2,1,$3,$4,'2026-12-29','Shop shelf','Serviced valve, not on a unit yet','in_stock') returning *",
    ['Fort Vale 3" FNPT PSV', '22066014', 'Unified Valve Group Ltd.', 'W15015265']))).rows[0];
  ok(item.status === 'in_stock' && item.created_by === admin && item.file_paths.length === 0, 'an admin can add a shop inventory item');
  await as(admin, () => q("insert into public.shop_inventory_costs (id, unit_cost, gst, extra_fees, total) values ($1, 397.81, 19.89, 31.82, 449.52)", [item.id]));
  ok(Number((await as(admin, () => q("select unit_cost from public.shop_inventory_costs where id=$1", [item.id]))).rows[0].unit_cost) === 397.81, 'an admin can record inventory costs');

  ok((await as(driver, () => q("select * from public.shop_inventory"))).rowCount === 0, 'a driver sees 0 shop inventory rows');
  ok((await as(driver, () => q("select * from public.shop_inventory_costs"))).rowCount === 0, 'a driver sees 0 shop inventory cost rows');
  ok(await fails(driver, "insert into public.shop_inventory (item) values ('sneak')") === '42501', 'a driver cannot add inventory');
  ok(await fails(driver, "insert into public.shop_inventory_costs (id, total) values ($1, 1)", [item.id]) === '42501', 'a driver cannot add inventory costs');
  ok(await fails(driver, "update public.shop_inventory set notes='x' where id=$1", [item.id]) === 'nochange', 'a driver cannot change inventory');
  ok((await as(lease, () => q("select * from public.shop_inventory"))).rowCount === 0, 'a lease admin sees 0 shop inventory rows');
  ok((await as(lease, () => q("select * from public.shop_inventory_costs"))).rowCount === 0, 'a lease admin sees 0 shop inventory cost rows');
  ok(await fails(null, "select * from public.shop_inventory") === '42501', 'a signed-out caller cannot read inventory');

  const receipt = 'inventory/' + item.id + '/receipt-1.jpg';
  await as(admin, () => q("update public.shop_inventory set file_paths=array[$2] where id=$1", [item.id, receipt]));
  await as(admin, () => q("insert into storage.objects (bucket_id, name) values ('safety-files', $1)", [receipt]));
  ok((await as(admin, () => q("select name from storage.objects where name=$1", [receipt]))).rowCount === 1, 'an admin can store a receipt under inventory/<id>/');
  ok((await as(driver, () => q("select name from storage.objects where name=$1", [receipt]))).rowCount === 0, 'a driver cannot read an inventory receipt');
  ok(await fails(driver, "insert into storage.objects (bucket_id, name) values ('safety-files', $1)", ['inventory/' + item.id + '/receipt-2.jpg']) === '42501', 'a driver cannot upload into safety-files inventory/');

  // Use on work order: admin adds the part line to work_order_costs and marks the item used.
  await as(admin, () => q("insert into public.work_order_costs (id, parts_cost, labour_cost, gst_rate, lines) values ($1, 397.81, 0, 0.05, $2::jsonb)",
    [wo, JSON.stringify([{ key: 'p:0', label: 'Fort Vale 3" FNPT PSV s/n 22066014', part: 'Fort Vale 3" FNPT PSV s/n 22066014', qty: 1, price: 397.81, hours: null }])]));
  await as(admin, () => q("update public.shop_inventory set status='used', used_on_work_order_id=$2 where id=$1", [item.id, wo]));
  const used = (await as(admin, () => q("select status, used_on_work_order_id from public.shop_inventory where id=$1", [item.id]))).rows[0];
  const lines = (await as(admin, () => q("select lines, parts_cost from public.work_order_costs where id=$1", [wo]))).rows[0];
  ok(used.status === 'used' && used.used_on_work_order_id === wo, 'using an item marks it used and links the work order');
  ok(lines.lines[0].part.indexOf('22066014') >= 0 && Number(lines.lines[0].price) === 397.81 && Number(lines.parts_cost) === 397.81, 'use-on-WO adds the part, qty and price to work_order_costs.lines');
  ok((await as(driver, () => q("select * from public.work_order_costs where id=$1", [wo]))).rowCount === 0, 'a driver still cannot read the work order cost line');

  await q("truncate public.shop_inventory_costs, public.shop_inventory, public.work_order_costs, public.work_orders, public.units, public.invites, public.profiles cascade; delete from auth.users");
  await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
