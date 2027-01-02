# Business rules

Verified in this tree. "Matches" means the code does what the rule says. Mismatches and gaps are called out.

## Units and trailers

`units.type` is `truck`, `trailer`, or `light`. Each unit stores insurance expiry, registration expiry, and CVIP inspection date / expiry. Light-duty units skip CVIP on the unit page and reminders (`js/app.js`). Reminder windows live on `settings` (defaults 30 / 60 days and 1000 / 3000 km).

## Binders and documents

`js/binder.js` is the paperwork checklist. Files go in `safety-files/binder/<unit id>/`. Admin document slots (`js/doc-slots.js`) write the same `binder_docs` rows. Drivers can add papers for units they picked or are assigned. `binder_docs.notes` are member-readable; dollar amounts are stripped for drivers (`fleet_55`).

## Maintenance schedules

Ordinary schedules use `maintenance_schedules` with km and/or days and/or engine hours. Whichever comes first is due. Hours reminder windows are 50 h and 100 h. Drivers may see hours.

Schedule 1 / 2 (`js/serviceschedules.js`, `fleet_56`):

- Schedule 1 (`s1`): oil change and grease. Trucks and light units.
- Schedule 2 (`s2`): grease only. Trucks, light units, trailers.
- Defaults in code: S1 every **25,000 km or 6 months**; S2 every **10,000 km or 3 months**. Hours: S1 every **300 h** and S2 every **100 h** on powered units; trailers have no hours.
- Due is whichever of km, date, or engine hours comes first. Hours show on the Service schedules page and the schedule editor.
- The office (and a lease admin on his own units) can Edit a schedule row to correct last-done date, km and hours, plus the km / months / hours intervals. Drivers do not see Edit.
- A work order Service type picker (None / Schedule 1 oil change & grease / Schedule 2 grease) attaches the matching schedule. Oil & filter change defaults to Schedule 1; grease-only defaults to Schedule 2. Completing Schedule 1 resets Schedule 1 and Schedule 2 with the work order date, odometer and engine hours. Completing Schedule 2 resets Schedule 2.
- The chosen checklist (`work_orders.service_checklist`) shows on the work order with tick boxes and prints on the work order PDF (ticked / unticked, who did it, date, km, hours).
- No reminders: S1/S2 rows are left out of the reminder list (`js/app.js` filters `schedule_kind`). Due status shows on the schedules page.
- Printable PDF checklists (blank, or a work order's ticks). Matches.

## Work orders

`js/workorders.js`. Drivers can start and complete work orders. Costs live in admin-only `work_order_costs` (GST 5%). Completing writes a `maintenance_logs` row. Optional engine hours sit under odometer on the work order form and on the PDF. When the office completes any work order, the app files a work order PDF at `logs/<log id>/invoice-WO-####.pdf` (Anarchy) or `invoice-FG-####.pdf` (Fiesel / lease units). Outside-shop invoices stay separate attachments. Drivers do not see those PDFs. Lease admins can manage work orders and costs on their own units (`fleet_61`).

The office can Edit a completed work order. The form reopens so they can change odometer km, engine hours, service type, checklist ticks, notes, and parts / labour lines. The WO number and completed status stay. Drivers do not see Edit or costs. If km, hours or service type change on a completed Schedule 1 / 2 WO, last-done on the matching schedules is corrected (S1 resets S1+S2, S2 resets S2). Saving remakes the work order PDF. `updated_by` / `updated_at` record who edited and when (`fleet_70`, sample, not applied live). Notes stay free of prices.

Fiesel Group units (`units.owner_id` set or `units.report_separately`) use their own FG sequence starting at 1. Anarchy keeps WO. Sample migration `fleet_69` (not applied live) moves C855 WO 64 and 73 to FG-0001 and FG-0002 and closes the Anarchy gaps so the next Anarchy number is 73.

## Shop inventory

Admin-only (`js/shopinventory.js`, `fleet_65`). Parts and serviced items bought for the shop that are not on a unit yet. Nothing goes on a work order until it is used on a job. Drivers and lease admins do not see the page, the menu item, or any rows. Costs (`unit_cost`, GST, extra fees, total) live in `shop_inventory_costs`. Receipts go in `safety-files/inventory/<id>/`. Location and notes are free text with no prices. **Use on work order** adds the part, qty and unit cost to that work order’s `work_order_costs.lines` and marks the item used.

## Pre-trip inspections

NSC Standard 13 Schedule 1 checklist. Submitted inspections are locked. Major defects show DO NOT DRIVE. Photos in `inspection-photos`.

## Load tickets

One row per paper ticket, volumes in m³. Drivers see and edit only their own tickets until approved. Photos in `safety-files/loads/<driver id>/`. Photo reader (`js/ocr.js`) fills fields on the device; nothing saves until the driver confirms.

Approval copies rates onto `load_ticket_rates`. Later card changes do not rewrite approved tickets.

Admin Loads month tables (By unit, By driver, and the other totals tables) show Name, Tickets, Hours, m³, Billed (line-haul + wait), FSC, and Total. Wait, chain-ups, and other sit inside Total; a short note under the row names chain-ups or other when those amounts are present. Driver By unit tables stay Name, Tickets, Hours, m³, with no FSC or client billed amounts. Admin Excel and CSV use Date, Ticket #, Unit, Driver, Customer, Hours, m³, Billed, FSC, Total. Those exports and the simpler billing report use the same filtered ticket set as the Loads screen. The Nordic invoice workbook layout is unchanged.

Admin Loads shows three money tiles from the same filtered ticket set as the other tiles (Year, Month, Unit, Driver, Status, Search). **Truck revenue** is line-haul + wait + other + FSC + chain-ups, the same figure as the Total column in the By unit / By driver tables, with the subline “incl. FSC”. **Brokerage** is 16% of line-haul + wait + other + FSC from the shared per-ticket pricing. Chain-ups are not subject to brokerage. **After brokerage** is Truck revenue minus Brokerage, with the subline “before GST”. Drivers never see these tiles.

## Client rate cards

Admin-only. Customer cards can have several dated rows (`customer_rates.effective_date`, `fleet_46`). A ticket uses the card in effect on its date. A lane is used only when its `effective_date` is blank or on/before the ticket date. Per-axle rates are not dated by that migration.

FSC is on the customer card (and can be overridden on an axle row or a ticket). Lanes have no FSC of their own; every lane uses its client's dated FSC. Types: none, percent, $ per hour, $ per m³. Percent FSC in `js/tickets.js` and `js/nordic-export.js` uses **line-haul + wait**, not chain-ups.

## Driver pay

Pay types in UI and `driver_pay_access`: **% contract** (`percent`) and **Hourly** (`hourly`). Matches.

% contract: driver's % of pay base (cube + hourly + wait + chain-ups when those rates exist). An m³ basis never adds hourly; an hourly basis never adds cube. Submitted hourly tickets with no lane use the axle row or the customer card in effect on the ticket date. Period pay is the period pay base × % rounded once. FSC is not in driver pay.

Hourly: wage × (ticket hours + wait hours).

Drivers can read and change **their own** `driver_pay_settings.pay_percent`. Office sets pay type, wage, and "Can see rates".

Printable pay statement order: total truck revenue (pre-FSC), the % share (period pay base × % rounded once), Adjustments, subtotal after adjustments, **GST 5%** on that subtotal, total pay. Fuel card deductions are stored at the full Max Fuel amount including GST; the statement shows each fuel line as stored ÷ 1.05, rounded to cents. Non-fuel adjustments show as entered. The total still equals share × 1.05 minus the full fuel amount. Approved reimbursements are added after total pay and are not in the GST base. Amount payable = total pay + reimbursements. Drivers can open their own statement, pick the month and period, and see their own deductions (read-only) and reimbursements. Admins add deductions. Drivers submit reimbursements with a receipt; only an admin approves.

When a client's approved billing is lower than the pay base a ticket was paid out on, the admin driver pay page shows a pending billing adjustment. That line is admin-only: not on the printable statement, PDF, or the driver's pay page. It is not deducted until an admin approves it, then it becomes an Adjustments line for the current or next period. Drivers never see client rates or FSC.

`schema.sql` comments on `fleet_59` still say sample / not applied live. Whether the live database has that table was **not** checked.

## Nordic invoice export

Admin-only `js/nordic-export.js` fills `templates/Nordic_ContractorInvoice_TEMPLATE.xlsx`. Lease-operator / separate units stay off that invoice. The Nordic invoice and the Loads billing report price each ticket with the same function as the on-screen Loads totals: saved m³ or hourly rate, wait, chain-ups, other, and FSC from the ticket's saved FSC (or the dated client card) on line-haul + wait, once. Gross billed (lines + wait) excludes FSC. FSC off: brokerage is 16% of lines + wait + other. FSC on: FSC is added once and brokerage is 16% of lines + wait + other + FSC. GST is 5% of (amount after brokerage + chain-ups). The report and exports follow the Loads Year, Month, unit, driver, customer, status, search, and report-view filters. Drivers never see the report, FSC, or client rates.

## Company branding

Admin Settings: name, colours, logo upload (resized, stored on `settings`). Lease admin: own name, colours, logo, GST #, address, phone on `lease_company_settings`. Work orders, work order PDFs, and maintenance schedules for a unit with `owner_id` or `report_separately` use that lease operator's branding (text fallback `Fiesel Group` when no logo is set). Anarchy units keep the Anarchy header. Address, phone and GST stay blank until entered.

## Photo reader

On-device Tesseract. First use downloads ~12 MB into cache `fleet-ocr-1`.

## Bug reports

Users file reports; admins list them. Screenshots in `bug-reports`. App can auto-file uncaught errors. Email function is not used (`js/app.js` comment: email off).

## Stated rules vs code

| Rule | Code |
|---|---|
| Drivers see only their own rates and pay. Never FSC, client rates, or costs. | **Mostly matches.** Drivers never read `customer_rates` / `load_ticket_rates` / cost tables. They can read only their own deductions and reimbursements (`fleet_63`). With **Can see rates** on (the default), they do get sanitized hourly / wait / chain-up views and their own pay. m³ rates and FSC stay hidden (`sql-driver-pay.js`). With rates off, those views return no rows; own pay still shows. |
| `load_ticket_rates` is admin-only. Deduction writes are admin-only. | **Matches** (lease admin can set rates on loads on his own units). Drivers SELECT only their own deduction rows. |
| Ticket notes, `units.notes`, `binder_docs.notes` are visible to drivers. | **Matches.** Unit and binder notes have `$` amounts stripped for drivers; ticket notes are not stripped. |
| Pay types only `% contract` and `Hourly`. | **Matches.** |
| Wait is $150/h. | **App matches** (`WAIT_ALL = 150` on rate save and CSV import; Nordic export falls back to 150). The database does **not** force `rate_wait = 150`. |
| FSC applies to line-haul plus wait. | **App matches** for percent FSC. An older comment in `schema.sql` still says "% of line-haul (volume $ + hourly $)" without wait. README section 6f says the same older wording. |
| No default per-m³ rate. | **Matches.** Approval and pricing ignore a default m³ rate. Default hourly / wait / chain-up may still apply. |
| Approved tickets fire `load_ticket_guard`. | **Matches.** Trigger on `load_tickets`. Drivers cannot approve. Approval needs a main rate ($/m³ and/or $/hour). |
| Every deploy bumps `sw.js`, `APP_VERSION`, and the two version tests. | **Matches as a process rule.** This release is v129. |

## Other notes

- README role table is older than lease admin / lease op driver.
- `js/app.js` `APP_VERSION` is `v129`; keep it in step with `sw.js` on any app deploy.
