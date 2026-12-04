#!/usr/bin/env python3
"""Build the SQL that loads Nordic Analytics' 2026 ticket + billing export into the fleet app (fleet_39).

NOTHING IS APPLIED BY THIS SCRIPT. It reads the CSVs, checks them, and writes plain SQL files you (or the
Supabase MCP / psql) apply later, once fleet_39_nordic_history.sql is live:

    python3 import_nordic_history.py --src /workspace/nordic-export/fleet-import --out ./sql-out
    psql "$DB_URL" --single-transaction -f sql-out/00_preflight.sql
    psql "$DB_URL" --single-transaction -f sql-out/01_tickets_01.sql   # ... one file per chunk, then 02_billing.sql, 90_verify.sql

Rules: never invent values; blanks stay blank (NULL). Ids are deterministic (uuid5 of the source row), every
insert is "on conflict do nothing", so running a file twice changes nothing. If the app already holds a ticket (source 'app') with the
same ticket number and date, the app ticket wins and that workbook row is skipped (with its rate/billing rows). Drivers/units are matched by name:
drivers by profiles.full_name (see DRIVER_MAP), units by the part of units.unit_number after the "/" (01/C850 -> C850).
A driver with no profile is kept by name only (driver_id null, driver_name = the workbook's text), the same way the
app keeps tickets of a deleted employee. Change a mapping with  --map "Derek=Derek Smith"  and re-run.
The generated SQL contains Anarchy's billing data: keep it OUT of the public GitHub Pages repo.
"""
import argparse, csv, json, os, sys, uuid
from collections import OrderedDict, defaultdict
from decimal import Decimal as D

NS = uuid.UUID('6f1a2b34-5c6d-4e7f-8a9b-0c1d2e3f4a5b')   # fixed namespace -> same ids on every run
DRIVER_MAP = {'Kyle': 'Kyle Gross', 'Brandon': 'Brandon Gross', 'Bryce': 'Bryce Eldridge', 'Chad': 'Chad Gross', 'Braden F': 'Braden Fiesel'}
MONTH_NOTE = {'2026-04': 'No Nordic payment stub was found for April.',
              '2026-10': 'Nordic Analytics: not yet received, expected about Dec 15, 2026.'}
CHUNK = 300


def q(v):
    if v is None or v == '': return 'null'
    return "'" + str(v).replace("'", "''") + "'"

def num(v, places=2):
    if v is None or str(v).strip() == '': return 'null'
    d = D(str(v))
    return str(d.quantize(D(1).scaleb(-places))) if places is not None else str(d)

def uid(*parts):
    return str(uuid.uuid5(NS, '|'.join(parts)))

def unit_sql(code):
    if not code: return 'null'
    return "(select id from public.units where not deleted and unit_number ~ '(^|/)%s$' limit 1)" % code.replace("'", "''")

def driver_sql(name):
    full = DRIVER_MAP.get(name)
    if not full: return 'null'
    return "(select id from public.profiles where not deleted and full_name = %s limit 1)" % q(full)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', default='/workspace/nordic-export/fleet-import')
    ap.add_argument('--out', default='./sql-out')
    ap.add_argument('--map', action='append', default=[], help='"Workbook name=Profile full name"')
    a = ap.parse_args()
    for m in a.map:
        k, v = m.split('=', 1); DRIVER_MAP[k.strip()] = v.strip()
    os.makedirs(a.out, exist_ok=True)
    tickets = list(csv.DictReader(open(os.path.join(a.src, 'tickets_2026.csv'), encoding='utf-8')))
    invoices = list(csv.DictReader(open(os.path.join(a.src, 'invoices_2026.csv'), encoding='utf-8')))
    tie = list(csv.DictReader(open(os.path.join(a.src, 'tieout_2026.csv'), encoding='utf-8')))

    ids = [uid('ticket', r['source_file'], r['ticket_no']) for r in tickets]
    assert len(set(ids)) == len(ids) == len(tickets), 'ticket ids are not unique'
    units = sorted({r['unit'] for r in tickets if r['unit']})
    names = sorted({r['driver'] for r in tickets if r['driver']})
    matched = {n: DRIVER_MAP[n] for n in names if n in DRIVER_MAP}
    unmatched = [n for n in names if n not in DRIVER_MAP]

    # ---- preflight (read-only): refuse to import if a mapped profile or a unit is missing ----
    pre = ['-- read-only preflight; raises if any expected profile or unit is missing', 'do $$ declare miss text := \'\'; begin']
    for n, full in matched.items():
        pre.append("  if not exists (select 1 from public.profiles where not deleted and full_name = %s) then miss := miss || ' profile:%s'; end if;" % (q(full), full.replace("'", "''")))
    for u in units:
        pre.append("  if not exists (select 1 from public.units where not deleted and unit_number ~ '(^|/)%s$') then miss := miss || ' unit:%s'; end if;" % (u, u))
    pre.append("  if not exists (select 1 from information_schema.columns where table_name = 'load_tickets' and column_name = 'source') then miss := miss || ' fleet_39 not applied'; end if;")
    pre.append("  if miss <> '' then raise exception 'Preflight failed, missing:%', miss; end if;")
    pre.append("  raise notice 'preflight OK: % profiles, % units mapped', " + str(len(matched)) + ", " + str(len(units)) + ";")
    pre.append('end $$;')
    open(os.path.join(a.out, '00_preflight.sql'), 'w').write('\n'.join(pre) + '\n')

    # ---- tickets (+ own rate + billing detail), CHUNK per file ----
    expected = defaultdict(lambda: defaultdict(D))   # month -> figures as the app will total them
    nofile = 0
    for start in range(0, len(tickets), CHUNK):
        part = tickets[start:start + CHUNK]; out = ['-- tickets %d-%d of %d (idempotent)' % (start + 1, start + len(part), len(tickets))]
        for r, tid in zip(part, ids[start:start + CHUNK]):
            m3 = num(r['volume_m3']); hrs = num(r['hours']); wait_h = num(r['wait_hours'])
            chain_n = int(D(r['chain_up_count'])) if r['chain_up_count'] else 0
            drv = r['driver']; dname = None if drv in DRIVER_MAP else (drv or None)
            out.append(
                "insert into public.load_tickets (id, driver_id, driver_name, ticket_date, ticket_number, unit_id, customer, from_location, to_location, product, volume_m3, loads, hours, wait_hours, chain_ups, status, source, approved_by_name, deleted) "
                "select %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 1, %s, %s, %d, 'approved', 'nordic_import', 'Nordic history import', false "
                "where not exists (select 1 from public.load_tickets a where a.source = 'app' and not a.deleted and a.ticket_number = %s and a.ticket_date = %s) on conflict (id) do nothing;" % (
                    q(tid), driver_sql(drv), q(dname), q(r['date']), q(r['ticket_no']), unit_sql(r['unit']), q(r['customer']), q(r['lane_from']), q(r['lane_to']), q(r['product']), m3, hrs, wait_h, chain_n, q(r['ticket_no']), q(r['date'])))
            rm3, rh = r['rate_m3'], r['rate_hour']
            basis = 'both' if (rm3 and rh) else ('m3' if rm3 else ('hourly' if rh else 'both'))
            chain_rate = num(D(r['chain_up']) / chain_n) if chain_n and r['chain_up'] else 'null'
            oc = 'null'
            fsc_amt = D(r['fsc_amount']) if r['fsc_amount'] else None
            oc = "'[]'::jsonb"
            if fsc_amt is not None:
                oc = "%s::jsonb" % q(json.dumps([{'name': 'FSC as submitted (%s%%)' % (D(r['fsc_pct']).normalize()), 'amount': float(fsc_amt), 'unit': 'flat'}]))
            out.append(
                "insert into public.load_ticket_rates (id, source, basis, rate_m3, rate_hour, rate_wait, chainup_charge, fsc_type, other_charges, deleted) "
                "select %s, 'imported', %s, %s, %s, %s, %s, 'none', %s, false where exists (select 1 from public.load_tickets t where t.id = %s and t.source = 'nordic_import') on conflict (id) do nothing;" % (
                    q(tid), q(basis), num(rm3), num(rh), num(r['wait_rate']), chain_rate, oc, q(tid)))
            out.append(
                "insert into public.load_ticket_import (id, import_ref, work_month, sheet_name, invoice_no, driver_text, unit_text, rate_unit, line_amount, wait_amount, chain_up_amount, fsc_base, fsc_pct, fsc_amount, billing_status, paid_date, flags, deleted) "
                "select %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, false where exists (select 1 from public.load_tickets t where t.id = %s and t.source = 'nordic_import') on conflict (id) do nothing;" % (
                    q(tid), q(r['source_file']), q(r['work_month']), q(r['sheet_name']), q(r['invoice_no']), q(drv), q(r['unit']), q(r['rate_unit']),
                    num(r['line_amount']), num(r['wait_amount']), num(r['chain_up']), num(r['fsc_base']), num(r['fsc_pct']), num(r['fsc_amount']),
                    q(r['billing_status']), q(r['paid_date']), q(r['flags']), q(tid)))
            # what the app will total for this ticket (main rate present, else the app shows "no rate" and leaves it out)
            e = expected[r['work_month']]
            e['tickets'] += 1
            if rm3 or rh:
                e['priced'] += 1
                e['app_total'] += D(r['line_amount'] or 0) + D(r['wait_amount'] or 0) + D(r['chain_up'] or 0) + (fsc_amt or D(0))
            else:
                e['no_rate'] += 1
                e['no_rate_amount'] += D(r['wait_amount'] or 0) + D(r['chain_up'] or 0) + (fsc_amt or D(0)) + D(r['line_amount'] or 0)
        open(os.path.join(a.out, '01_tickets_%02d.sql' % (start // CHUNK + 1)), 'w').write('\n'.join(out) + '\n')

    # ---- billing: month payments + invoices ----
    bill = ['-- invoices and month payments (idempotent)']
    months = OrderedDict()
    for r in invoices: months.setdefault(r['work_month'], r)
    for mth, r in months.items():
        bill.append(
            "insert into public.nordic_month_payments (id, work_month, payment_status, paid_date, eft_amount, deposit_nos, stub_files, month_submitted_total, month_end_invoice_ref, month_end_invoice_total, check_note, note) values "
            "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) on conflict (id) do nothing;" % (
                q(uid('month', mth)), q(mth), q(r['payment_status']), q(r['nordic_payment_dates']), num(r['nordic_payment_amount_month']), q(r['nordic_direct_deposit_nos']),
                q(r['nordic_payment_stub_files']), num(r['month_submitted_total_all_invoices']), q(r['nordic_month_end_invoice_ref']), num(r['nordic_month_end_invoice_total']),
                q(r['month_payment_check_note']), q(MONTH_NOTE.get(mth))))
    for r in invoices:
        src_kind = 'nordic_approved_copy_ocr' if ('FEB_WORKBOOK_NOT_FOUND' in r['flags'] or 'NOT_IN_AUG_WORKBOOK' in r['flags']) else 'workbook'
        bill.append(
            "insert into public.nordic_invoices (id, invoice_no, work_month, unit_id, unit_label, sheet_name, invoice_date, drivers, tickets, volume_m3, hours, gross_lines, wait_amount, chain_ups, fsc_base, fsc_amount_known, subject_to_brokerage, brokerage_rate, brokerage_amount, subtotal, gst, total_due_submitted, nordic_approved_total, data_source, flags, deleted) values "
            "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, false) on conflict (id) do nothing;" % (
                q(uid('invoice', r['work_month'], r['invoice_no'], r['sheet_name'], r['subject_to_brokerage'])), q(r['invoice_no']), q(r['work_month']), unit_sql(r['unit']), q(r['unit']), q(r['sheet_name']),
                q(r['invoice_date']), q(r['drivers']), r['tickets'] or 'null', num(r['volume_m3']), num(r['hours']), num(r['gross_lines']), num(r['wait_amount']), num(r['chain_ups']),
                num(r['fsc_base']), num(r['fsc_amount_known']), num(r['subject_to_brokerage']), num(r['brokerage_rate'], 4), num(r['brokerage_amount']), num(r['subtotal']), num(r['gst_5pct']),
                num(r['total_due_submitted']), num(r['nordic_approved_total_ocr']), q(src_kind), q(r['flags'])))
    open(os.path.join(a.out, '02_billing.sql'), 'w').write('\n'.join(bill) + '\n')

    # ---- expected figures + verify SQL ----
    tie_m = defaultdict(lambda: defaultdict(D))
    for r in tie:
        if r['empty_sheet']: continue
        tie_m[r['work_month']]['subject'] += D(r['workbook_subject_to_brokerage']); tie_m[r['work_month']]['chain'] += D(r['workbook_chain_up'])
        tie_m[r['work_month']]['subtotal'] += D(r['workbook_subtotal']); tie_m[r['work_month']]['total_due'] += D(r['workbook_total_due'])
    rows = []
    for mth in sorted(expected):
        e = expected[mth]; t = tie_m[mth]
        nordic_gross = t['subject'] + t['chain']
        rows.append({'work_month': mth, 'tickets': int(e['tickets']), 'priced': int(e['priced']), 'no_rate_tickets': int(e['no_rate']), 'app_total': str(e['app_total']),
                     'no_rate_amount': str(e['no_rate_amount']), 'nordic_subject_plus_chain': str(nordic_gross), 'diff': str(nordic_gross - e['app_total']),
                     'nordic_tie_subtotal': str(t['subtotal']), 'nordic_tie_total_due': str(t['total_due'])})
    with open(os.path.join(a.out, 'expected_by_month.csv'), 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys())); w.writeheader(); w.writerows(rows)
    ver = ["-- read-only: what the database holds after the import, per month (compare with expected_by_month.csv)",
           "select to_char(t.ticket_date, 'YYYY-MM') as month, count(*) as tickets, count(*) filter (where r.rate_m3 is not null or r.rate_hour is not null) as priced,",
           "  sum(coalesce(i.line_amount,0)+coalesce(i.wait_amount,0)+coalesce(i.chain_up_amount,0)+coalesce(i.fsc_amount,0)) filter (where r.rate_m3 is not null or r.rate_hour is not null) as app_total",
           "from public.load_tickets t join public.load_ticket_import i on i.id = t.id join public.load_ticket_rates r on r.id = t.id",
           "where t.source = 'nordic_import' group by 1 order by 1;",
           "select count(*) as imported_tickets, count(*) filter (where driver_id is null) as no_profile, count(*) filter (where unit_id is null) as no_unit from public.load_tickets where source = 'nordic_import';",
           "select count(*) as invoices, count(distinct work_month) as months from public.nordic_invoices;"]
    open(os.path.join(a.out, '90_verify.sql'), 'w').write('\n'.join(ver) + '\n')

    rep = {'tickets': len(tickets), 'months': sorted(expected), 'drivers_matched': matched, 'drivers_unmatched': {n: sum(1 for r in tickets if r['driver'] == n) for n in unmatched},
           'blank_driver_rows': sum(1 for r in tickets if not r['driver']), 'units': units, 'blank_unit_rows': sum(1 for r in tickets if not r['unit']),
           'files': sorted(os.listdir(a.out))}
    json.dump(rep, open(os.path.join(a.out, 'report.json'), 'w'), indent=1)
    print(json.dumps(rep, indent=1))

if __name__ == '__main__':
    main()
