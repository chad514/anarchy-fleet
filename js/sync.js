/* Fleet Manager — local store (IndexedDB) + outbox + sync engine for Supabase.
   Every change is written to IndexedDB first and queued in the "outbox".
   sync(): push the outbox (oldest first), then pull everything that changed on the
   server since the last sync (server column synced_at). Conflicts: last-write-wins on
   updated_at (enforced by the database trigger); deletes are soft (deleted = true). */
(function (root) {
  'use strict';
  var SAFETY = ['worker_records', 'tickets', 'documents', 'bulletins', 'acknowledgements', 'meetings', 'hazard_assessments', 'incidents',
    'corrective_actions', 'courses', 'course_keys', 'course_attempts', 'training_records', 'wallet_cards'];
  var TABLES = ['profiles', 'worker_names', 'settings', 'lease_company_settings', 'units', 'maintenance_schedules', 'maintenance_logs', 'maintenance_log_costs', 'maintenance_log_full_text', 'office_notes_full_text', 'inspections', 'defects', 'defect_repair_costs', 'work_orders', 'work_order_costs', 'shop_inventory', 'shop_inventory_costs', 'driver_equipment', 'binder_docs', 'load_tickets', 'customer_rates', 'customer_axle_rates', 'lane_rates', 'lane_location_hints', 'load_ticket_rates', 'driver_pay_settings', 'driver_pay_deductions', 'driver_pay_reimbursements', 'pay_billing_discrepancies', 'driver_pay_access', 'driver_line_haul_lanes', 'driver_customer_pay_rates', 'driver_ticket_pay', 'load_ticket_import', 'nordic_invoices', 'nordic_month_payments', 'bug_reports'].concat(SAFETY);
  var PUSH_ORDER = ['bug_reports', 'settings', 'lease_company_settings', 'units', 'maintenance_schedules', 'maintenance_logs', 'maintenance_log_costs', 'maintenance_log_full_text', 'office_notes_full_text', 'inspections', 'defects', 'defect_repair_costs', 'work_orders', 'work_order_costs', 'shop_inventory', 'shop_inventory_costs', 'driver_equipment', 'binder_docs', 'load_tickets', 'customer_rates', 'customer_axle_rates', 'lane_rates', 'load_ticket_rates', 'driver_pay_settings', 'driver_pay_deductions', 'driver_pay_reimbursements', 'pay_billing_discrepancies', 'driver_pay_access', // parents before children; lane_location_hints, driver_line_haul_lanes, driver_customer_pay_rates, driver_ticket_pay, worker_names, load_ticket_import, nordic_invoices and nordic_month_payments are pull-only
    'worker_records', 'tickets', 'documents', 'bulletins', 'courses', 'course_keys', 'acknowledgements', 'meetings', 'hazard_assessments', 'incidents',
    'corrective_actions', 'course_attempts', 'training_records', 'wallet_cards'];
  var BUCKET = 'inspection-photos'; // private Supabase Storage bucket for defect photos + signatures
  var SAFETY_BUCKET = 'safety-files'; // private bucket for safety files: docs/, meetings/, incidents/, tickets/, flha/, sig/, binder/, loads/, logs/, signoffs/, wallet-cards/, reimbursements/, inventory/
  var BUG_BUCKET = 'bug-reports'; // private bucket for bug-report screenshots: bugs/<user id>/<report id>.jpg
  function bucketFor(path) { return /^bugs\//.test(path) ? BUG_BUCKET : /^(docs|meetings|incidents|tickets|flha|sig|binder|loads|logs|signoffs|wallet-cards|reimbursements|inventory)\//.test(path) ? SAFETY_BUCKET : BUCKET; }
  var COLUMNS = {
    driver_equipment: ['id', 'driver_id', 'truck_id', 'trailer_ids', 'selected_at', 'deleted', 'updated_at'],
    units: ['id', 'unit_number', 'type', 'make', 'model', 'year', 'vin', 'plate', 'province', 'status', 'driver_id', 'odometer', 'engine_hours', 'axles', 'insurer', 'insurance_policy', 'insurance_expiry',
      'registration_expiry', 'cvip_inspection_date', 'cvip_expiry', 'notes', 'crosses_us', 'extra_provincial', 'hauls_dg', 'leased', 'report_separately', 'owner_id', 'oversize', 'tank_trailer', 'tank_spec', 'deleted', 'created_by', 'created_at', 'updated_at'],
    binder_docs: ['id', 'unit_id', 'item_key', 'file_paths', 'doc_number', 'expires_on', 'in_vehicle', 'na', 'notes', 'done_on', 'interval_months', 'facility_reg', 'created_by', 'deleted', 'created_at', 'updated_at'],
    load_tickets: ['id', 'driver_id', 'ticket_date', 'ticket_number', 'unit_id', 'trailer_id', 'axles', 'customer', 'po_afe', 'from_location', 'to_location', 'product', 'volume_m3', 'loads',
      'start_time', 'end_time', 'hours', 'wait_hours', 'chain_ups', 'notes', 'photo_paths', 'status', 'approved_by', 'approved_at', 'created_by', 'deleted', 'created_at', 'updated_at'],
    customer_rates: ['id', 'customer', 'is_default', 'basis', 'rate_m3', 'rate_hour', 'rate_wait', 'chainup_charge', 'fsc_type', 'fsc_value', 'fsc_effective', 'other_charges', 'effective_date', 'source', 'confidence', 'notes', 'created_by', 'deleted', 'created_at', 'updated_at'],
    lane_rates: ['id', 'customer', 'from_location', 'to_location', 'axles', 'basis', 'rate_m3', 'rate_hour', 'fsc_type', 'fsc_value', 'fsc_effective', 'effective_date', 'source', 'notes', 'confidence', 'created_by', 'deleted', 'created_at', 'updated_at'],
    customer_axle_rates: ['id', 'customer', 'axles', 'basis', 'rate_m3', 'rate_hour', 'fsc_type', 'fsc_value', 'fsc_effective', 'effective_date', 'source', 'notes', 'confidence', 'created_by', 'deleted', 'created_at', 'updated_at'],
    lane_location_hints: ['id', 'customer', 'from_location', 'to_location', 'deleted', 'created_at', 'updated_at'],
    load_ticket_rates: ['id', 'source', 'basis', 'rate_m3', 'rate_hour', 'rate_wait', 'chainup_charge', 'fsc_type', 'fsc_value', 'fsc_effective', 'other_charges', 'lane_id', 'lane_from', 'lane_to', 'axles', 'created_by', 'deleted', 'created_at', 'updated_at'],
    driver_pay_settings: ['id', 'driver_id', 'pay_percent', 'updated_by', 'deleted', 'created_at', 'updated_at'],
    driver_pay_deductions: ['id', 'driver_id', 'pay_period_start', 'amount', 'type', 'note', 'created_by', 'deleted', 'created_at', 'updated_at'], // fleet_59 / fleet_63: fuel card deductions; drivers read their own rows
    driver_pay_reimbursements: ['id', 'driver_id', 'receipt_date', 'pay_period_start', 'description', 'amount', 'receipt_path', 'status', 'reviewed_by', 'reviewed_at', 'created_by', 'deleted', 'created_at', 'updated_at'], // fleet_63
    pay_billing_discrepancies: ['id', 'driver_id', 'ticket_id', 'pay_period_start', 'paid_base', 'approved_billing', 'deduct_amount', 'status', 'deduction_id', 'note', 'created_by', 'reviewed_by', 'reviewed_at', 'deleted', 'created_at', 'updated_at'], // fleet_67: admin-only pending billing adjustments
    driver_pay_access: ['id', 'driver_id', 'can_see_rates', 'pay_type', 'hourly_wage', 'updated_by', 'deleted', 'created_at', 'updated_at'], // admin writes; the employee only reads their own row
    driver_line_haul_lanes: ['id', 'customer', 'from_location', 'to_location', 'axles', 'basis', 'rate_m3', 'rate_hour', 'effective_date', 'deleted', 'created_at', 'updated_at'],
    driver_customer_pay_rates: ['id', 'customer', 'is_default', 'rate_hour', 'rate_wait', 'chainup_charge', 'effective_date', 'deleted', 'created_at', 'updated_at'],
    driver_ticket_pay: ['id', 'driver_id', 'ticket_date', 'driver_pay', 'pay_percent', 'matched', 'deleted', 'created_at', 'updated_at', 'pay_base', 'cube', 'hourly', 'wait', 'chain'], // own pay per ticket; fleet_64 adds pay-base parts (nulled when rates are hidden)
    worker_names: ['id', 'full_name', 'active', 'deleted', 'updated_at'],
    maintenance_schedules: ['id', 'unit_id', 'name', 'interval_km', 'interval_days', 'interval_hours', 'schedule_kind', 'interval_months', 'last_done_date', 'last_done_km', 'last_done_hours', 'notes', 'deleted', 'created_by', 'created_at', 'updated_at', 'updated_by'],
    maintenance_logs: ['id', 'unit_id', 'schedule_id', 'entry_type', 'date', 'odometer', 'hours', 'work_done', 'shop', 'file_paths', 'deleted', 'created_by', 'created_at', 'updated_at'],
    maintenance_log_costs: ['id', 'cost', 'deleted', 'created_at', 'updated_at'],
    maintenance_log_full_text: ['id', 'full_text', 'deleted', 'created_at', 'updated_at'], // fleet_54: admin-only full repair text (with costs); pulled only, written by the server trigger
    office_notes_full_text: ['id', 'source_table', 'row_id', 'unit_id', 'full_text', 'deleted', 'created_at', 'updated_at'], // fleet_55: admin-only full unit / binder notes (with amounts); pulled only
    lease_company_settings: ['id', 'company_name', 'logo', 'primary_color', 'header_color', 'gst_number', 'company_address', 'company_phone', 'deleted', 'created_at', 'updated_at'],
    settings: ['id', 'company_name', 'primary_color', 'header_color', 'logo', 'logo_mode', 'window_1_days', 'window_2_days', 'km_window_1', 'km_window_2', 'hide_no_pretrip', 'gst_number', 'company_address', 'required_tickets', 'binder_defaults', 'axle_options', 'service_schedules', 'deleted', 'updated_at'],
    inspections: ['id', 'kind', 'unit_id', 'trailer_ids', 'driver_id', 'driver_name', 'inspected_at', 'odometer', 'location', 'latitude', 'longitude', 'items', 'result', 'certified',
      'signature_path', 'photo_paths', 'repair_note', 'deleted', 'created_at', 'updated_at'],
    defects: ['id', 'inspection_id', 'unit_id', 'item_key', 'item_label', 'severity', 'note', 'photo_paths', 'status', 'reported_by', 'reported_at', 'repaired_at', 'repair_note',
      'repaired_by', 'log_id', 'deleted', 'created_at', 'updated_at'],
    defect_repair_costs: ['id', 'cost', 'deleted', 'created_at', 'updated_at'],
    work_order_costs: ['id', 'parts_cost', 'labour_cost', 'shop_rate', 'gst_rate', 'lines', 'deleted', 'created_at', 'updated_at'],
    work_orders: ['id', 'wo_number', 'wo_prefix', 'unit_id', 'status', 'opened_on', 'completed_on', 'odometer', 'hours', 'shop', 'notes', 'defect_ids', 'schedule_ids', 'other_items', 'service_checklist', 'file_paths', 'log_id', 'created_by', 'created_by_name', 'deleted', 'created_at', 'updated_at', 'updated_by'],
    shop_inventory: ['id', 'item', 'part_number', 'serial', 'qty', 'supplier', 'invoice_number', 'purchase_date', 'location', 'notes', 'status', 'used_on_work_order_id', 'file_paths', 'created_by', 'deleted', 'created_at', 'updated_at'],
    shop_inventory_costs: ['id', 'unit_cost', 'gst', 'extra_fees', 'total', 'deleted', 'created_at', 'updated_at'],
    // ---- safety & compliance ----
    worker_records: ['id', 'worker_id', 'position', 'phone', 'emergency_contact', 'emergency_phone', 'hire_date', 'licence_number', 'licence_class', 'licence_province',
      'licence_expiry', 'air_brake', 'medical_expiry', 'abstract_date', 'notes', 'deleted', 'created_at', 'updated_at'],
    tickets: ['id', 'worker_id', 'ticket_type', 'title', 'issuer', 'ticket_number', 'issued_on', 'expires_on', 'photo_paths', 'file_paths', 'verified', 'verified_by', 'signoff_path', 'signoff_on', 'signoff_label', 'notes', 'created_by', 'deleted', 'created_at', 'updated_at'],
    documents: ['id', 'category', 'title', 'code', 'body', 'file_path', 'link_url', 'version', 'revised_on', 'published', 'requires_signoff', 'audience', 'assigned_to',
      'product', 'supplier', 'sds_revision', 'jurisdiction', 'created_by', 'deleted', 'created_at', 'updated_at'],
    bulletins: ['id', 'title', 'body', 'priority', 'published', 'published_at', 'expires_on', 'requires_ack', 'audience', 'assigned_to', 'attachment_path', 'created_by', 'deleted', 'created_at', 'updated_at'],
    acknowledgements: ['id', 'kind', 'item_id', 'version', 'worker_id', 'signer_name', 'signed_at', 'signature_path', 'deleted', 'created_at', 'updated_at'],
    meetings: ['id', 'meeting_type', 'held_at', 'topic', 'location', 'leader_id', 'leader_name', 'notes', 'hazards_discussed', 'attachment_paths', 'attendees', 'created_by', 'deleted', 'created_at', 'updated_at'],
    hazard_assessments: ['id', 'worker_id', 'done_at', 'job', 'location', 'latitude', 'longitude', 'unit_id', 'hazards', 'ppe', 'other_controls', 'crew', 'check_in_plan',
      'signer_name', 'signature_path', 'status', 'closed_at', 'close_note', 'deleted', 'created_at', 'updated_at'],
    incidents: ['id', 'reported_by', 'reported_at', 'occurred_at', 'incident_type', 'location', 'latitude', 'longitude', 'unit_id', 'worker_ids', 'other_people', 'description',
      'injury', 'injury_detail', 'treatment', 'immediate_actions', 'witnesses', 'photo_paths', 'status', 'severity', 'investigated_by', 'root_cause', 'contributing_factors',
      'investigation_notes', 'ohs_reportable', 'wcb_reported', 'closed_at', 'closed_by', 'deleted', 'created_at', 'updated_at'],
    corrective_actions: ['id', 'source_type', 'source_id', 'title', 'description', 'owner_id', 'due_date', 'priority', 'status', 'completed_at', 'completion_note', 'closed_at', 'closed_by',
      'created_by', 'deleted', 'created_at', 'updated_at'],
    courses: ['id', 'title', 'description', 'content', 'link_url', 'file_path', 'questions', 'pass_mark', 'renewal_months', 'required', 'audience', 'assigned_to', 'published', 'version',
      'created_by', 'deleted', 'created_at', 'updated_at'],
    course_keys: ['id', 'answers', 'deleted', 'created_at', 'updated_at'],
    course_attempts: ['id', 'course_id', 'version', 'worker_id', 'answers', 'submitted_at', 'deleted', 'created_at', 'updated_at'],
    training_records: ['id', 'worker_id', 'course_id', 'title', 'completed_on', 'expires_on', 'score', 'attempt_id', 'source', 'notes', 'signoff_path', 'signoff_on', 'signoff_label', 'file_paths', 'created_by', 'deleted', 'created_at', 'updated_at'],
    wallet_cards: ['id', 'worker_id', 'ticket_id', 'training_record_id', 'title', 'ticket_type', 'issuer', 'certificate_number', 'issued_on', 'expires_on', 'source', 'employer_file_path', 'signed_file_path', 'preview_path', 'status', 'employer_signed_by', 'employer_signed_at', 'driver_signed_by', 'driver_signed_at', 'driver_attested', 'sha256', 'created_by', 'deleted', 'created_at', 'updated_at'],
    bug_reports: ['id', 'reported_by', 'reporter_name', 'reporter_email', 'title', 'what_went_wrong', 'steps', 'page', 'app_version', 'device', 'screenshot_path', 'status', 'resolved_by', 'resolved_at', 'emailed_at', 'email_error', 'deleted', 'created_at', 'updated_at']
  };
  // values used instead of "empty" for NOT NULL columns (so a row made on an older screen never breaks the upload)
  var DEFAULTS = {
    binder_docs: { file_paths: [], in_vehicle: false, na: false },
    units: { report_separately: false },
    maintenance_logs: { file_paths: [] },
    work_orders: { status: 'open', wo_prefix: 'WO', defect_ids: [], schedule_ids: [], other_items: [], service_checklist: [], file_paths: [] },
    shop_inventory: { qty: 1, status: 'in_stock', file_paths: [] },
    load_tickets: { loads: 1, chain_ups: 0, photo_paths: [], status: 'submitted' },
    driver_pay_reimbursements: { status: 'pending' },
    pay_billing_discrepancies: { status: 'pending' },
    customer_rates: { basis: 'both', is_default: false, fsc_type: 'none', other_charges: [], confidence: 'known' },
    lane_rates: { basis: 'both', confidence: 'known' },
    customer_axle_rates: { basis: 'both', confidence: 'known' },
    load_ticket_rates: { basis: 'both', source: 'approved', fsc_type: 'none', other_charges: [] },
    driver_pay_settings: { pay_percent: 0, deleted: false },
    driver_pay_access: { can_see_rates: true, pay_type: 'percent', deleted: false },
    settings: { binder_defaults: {}, axle_options: [6, 7, 8] },
    worker_records: { licence_province: 'AB', air_brake: false },
    tickets: { photo_paths: [], file_paths: [], verified: false },
    documents: { category: 'policy', version: 1, published: false, requires_signoff: false, audience: 'all', assigned_to: [] },
    bulletins: { priority: 'info', published: false, requires_ack: true, audience: 'all', assigned_to: [] },
    acknowledgements: { version: 1 },
    meetings: { meeting_type: 'toolbox', attachment_paths: [], attendees: [] },
    hazard_assessments: { hazards: [], ppe: [], status: 'open' },
    incidents: { incident_type: 'near_miss', worker_ids: [], injury: false, treatment: 'none', photo_paths: [], status: 'reported', ohs_reportable: false, wcb_reported: false },
    corrective_actions: { source_type: 'other', priority: 'medium', status: 'open' },
    courses: { questions: [], pass_mark: 80, required: false, audience: 'all', assigned_to: [], published: false, version: 1 },
    course_keys: { answers: [] },
    course_attempts: { version: 1, answers: [] },
    training_records: { source: 'manual', file_paths: [] },
    wallet_cards: { source: 'workhub', status: 'awaiting_driver', driver_attested: false, deleted: false },
    bug_reports: { status: 'open', deleted: false }
  };
  var OVERLAP_MS = 60000, PAGE = 1000, CHUNK = 200;
  // Employees only pull (and keep) their own rows of these personal tables. The database already refuses the rest
  // (fleet_35 row level security); this keeps the phone honest even if a policy is ever loosened, and clears
  // other people's full profile rows (email, role) an older version left on the device. Admins pull everything.
  // Inspections, driver_equipment and meetings are shared (Chad, pt131u) and are not listed here.
  var OWN_COLUMN = { profiles: 'id', load_tickets: 'driver_id', driver_pay_settings: 'driver_id', driver_pay_access: 'driver_id', driver_ticket_pay: 'driver_id',
    tickets: 'worker_id', worker_records: 'worker_id', training_records: 'worker_id', wallet_cards: 'worker_id', acknowledgements: 'worker_id',
    course_attempts: 'worker_id', hazard_assessments: 'worker_id', incidents: 'reported_by', corrective_actions: 'owner_id', bug_reports: 'reported_by' };
  var OWN_SCOPE_KEY = 'scope:own-data-2';
  // A lease admin (fleet_45: a lease operator the admin gave a limited admin side) also gets the loads on his own units and the profiles of
  // the drivers assigned to them. The database decides exactly which rows (RLS); the phone just does not narrow these two to his own rows.
  var LEASE_WIDE = { profiles: 1, load_tickets: 1 }, LEASE_SCOPE_KEY = 'scope:lease-admin';

  function uuid() {
    if (root.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.from(b).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  // monotonic ISO timestamp (two quick edits never get the same updated_at)
  var lastStamp = 0;
  function stamp() { var t = Date.now(); if (t <= lastStamp) t = lastStamp + 1; lastStamp = t; return new Date(t).toISOString(); }

  // ---------- tiny IndexedDB wrapper ----------
  // Bump IDB_VERSION whenever a new table/store is added so existing devices
  // run onupgradeneeded and create the store. Never raise this in a way that
  // deletes object stores — only add missing ones.
  var IDB_VERSION = 25; // shop_inventory + shop_inventory_costs (fleet_65); v24 // pay_billing_discrepancies (fleet_67); v23 // driver_pay_reimbursements (fleet_63); v22 // driver_pay_deductions (fleet_59); v20 // office_notes_full_text (fleet_55); v19 // maintenance_log_full_text (fleet_54); v18 // work_orders + work_order_costs (fleet_52); v17 bug_reports (fleet_40); v53 added load_ticket_import, nordic_invoices, nordic_month_payments; v49 added driver_pay_access; v47 added worker_names
  function hasStore(db, name) {
    return !!(db && db.objectStoreNames && db.objectStoreNames.contains(name));
  }
  function existingStores(db, stores) {
    var list = Array.isArray(stores) ? stores : [stores];
    return list.filter(function (s) { return hasStore(db, s); });
  }
  function idb(name) {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(name, IDB_VERSION);
      r.onupgradeneeded = function () {
        var d = r.result;
        TABLES.forEach(function (t) { if (!d.objectStoreNames.contains(t)) d.createObjectStore(t, { keyPath: 'id' }); });
        if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { keyPath: 'key' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'path' }); // photos/signatures: {path, data: ArrayBuffer, type, uploaded}
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function tx(db, stores, mode, fn) {
    return new Promise(function (res, rej) {
      var list = existingStores(db, stores);
      if (!list.length) { res(undefined); return; }
      var t = db.transaction(list, mode), out;
      t.oncomplete = function () { res(out); }; t.onerror = function () { rej(t.error); }; t.onabort = function () { rej(t.error || new Error('IndexedDB aborted')); };
      try { out = fn(t); }
      catch (e) { try { t.abort(); } catch (e2) { } rej(e); }
    });
  }
  function getAll(db, store) {
    if (!hasStore(db, store)) return Promise.resolve([]);
    return new Promise(function (res, rej) { var r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; });
  }

  function SyncStore(opts) {
    this.dbName = opts.dbName || 'fleet-sync';
    this.client = opts.client || null;           // supabase-js client (or a stub with the same API)
    this.listeners = [];
    this.data = {}; this.outbox = {}; this.meta = {}; this.files = {}; this.urls = {};
    this.state = { phase: 'idle', error: null, lastSync: null };
    this.syncing = null;
  }
  SyncStore.prototype.init = function () {
    var self = this;
    return idb(this.dbName).then(function (db) {
      self.db = db;
      return Promise.all(TABLES.concat(['outbox', 'meta']).map(function (t) { return getAll(db, t).then(function (rows) { return [t, rows]; }); }));
    }).then(function (all) {
      all.forEach(function (p) {
        if (p[0] === 'outbox') p[1].forEach(function (o) { self.outbox[o.key] = o; });
        else if (p[0] === 'meta') p[1].forEach(function (m) { self.meta[m.k] = m.v; });
        else { var m = {}; p[1].forEach(function (r) { m[r.id] = r; }); self.data[p[0]] = m; }
      });
      self.state.lastSync = self.meta.lastSync || null;
      return self.loadFileMeta();
    }).then(function () { return self; });
  };
  // remember which photo files are on this device and which still need uploading (file bytes stay in IndexedDB)
  SyncStore.prototype.loadFileMeta = function () {
    var self = this, old = Date.now() - 30 * 864e5, drop = [];
    if (!hasStore(this.db, 'files')) return Promise.resolve();
    return new Promise(function (res, rej) {
      var t = self.db.transaction('files', 'readwrite'), c = t.objectStore('files').openCursor();
      c.onsuccess = function () {
        var cur = c.result; if (!cur) return;
        var v = cur.value;
        if (v.uploaded && Date.parse(v.created_at || 0) < old && v.path.indexOf('binder/') !== 0) { cur.delete(); drop.push(v.path); } // uploaded long ago: free space, it can be downloaded again
        else self.files[v.path] = { uploaded: !!v.uploaded, failed: !!v.failed };
        cur.continue();
      };
      t.oncomplete = function () { res(); }; t.onerror = function () { rej(t.error); };
    });
  };
  SyncStore.prototype.on = function (fn) { this.listeners.push(fn); };
  SyncStore.prototype.emit = function (what) { var s = this; this.listeners.forEach(function (fn) { try { fn(what, s); } catch (e) { console.error(e); } }); };
  // live (not deleted) rows of a table
  SyncStore.prototype.list = function (t) { var m = this.data[t] || {}; return Object.keys(m).map(function (k) { return m[k]; }).filter(function (r) { return !r.deleted; }); };
  SyncStore.prototype.get = function (t, id) { var r = (this.data[t] || {})[id]; return r && !r.deleted ? r : null; };
  SyncStore.prototype.setMeta = function (k, v) { this.meta[k] = v; var db = this.db; return tx(db, 'meta', 'readwrite', function (t) { if (v === undefined) t.objectStore('meta').delete(k); else t.objectStore('meta').put({ k: k, v: v }); }); };
  SyncStore.prototype.pendingFiles = function () { var f = this.files; return Object.keys(f).filter(function (p) { return !f[p].uploaded && !f[p].failed; }); };
  SyncStore.prototype.pendingCount = function () { return Object.keys(this.outbox).length + this.pendingFiles().length; };
  // keep a photo/signature on the device until it is uploaded
  SyncStore.prototype.putFile = function (path, blob) {
    var self = this;
    return blob.arrayBuffer().then(function (buf) {
      self.files[path] = { uploaded: false };
      self.urls[path] = URL.createObjectURL(blob);
      return tx(self.db, 'files', 'readwrite', function (t) { t.objectStore('files').put({ path: path, data: buf, type: blob.type || 'image/jpeg', uploaded: false, created_at: new Date().toISOString() }); });
    }).then(function () { self.emit('local'); return path; });
  };
  SyncStore.prototype.getFile = function (path) {
    var db = this.db;
    if (!hasStore(db, 'files')) return Promise.resolve(null);
    return new Promise(function (res, rej) { var r = db.transaction('files').objectStore('files').get(path); r.onsuccess = function () { res(r.result || null); }; r.onerror = function () { rej(r.error); }; });
  };
  // a URL for an <img>: from this device if we have it, otherwise downloaded (and kept) when online
  SyncStore.prototype.fileUrl = function (path) {
    var self = this;
    if (this.urls[path]) return Promise.resolve(this.urls[path]);
    return this.getFile(path).then(function (f) {
      if (f) return (self.urls[path] = URL.createObjectURL(new Blob([f.data], { type: f.type })));
      if (!self.client || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
      return self.client.storage.from(bucketFor(path)).download(path).then(function (r) {
        if (r.error || !r.data) return null;
        return r.data.arrayBuffer().then(function (buf) {
          self.files[path] = { uploaded: true };
          return tx(self.db, 'files', 'readwrite', function (t) { t.objectStore('files').put({ path: path, data: buf, type: r.data.type || 'image/jpeg', uploaded: true, created_at: new Date().toISOString() }); })
            .then(function () { return (self.urls[path] = URL.createObjectURL(r.data)); });
        });
      }).catch(function () { return null; });
    });
  };
  SyncStore.prototype.pushFiles = function () {
    var self = this;
    return this.pendingFiles().reduce(function (p, path) {
      return p.then(function () {
        return self.getFile(path).then(function (f) {
          if (!f) { delete self.files[path]; return; }
          return self.client.storage.from(bucketFor(path)).upload(path, f.data, { contentType: f.type, upsert: false }).then(function (r) {
            var e = r.error, st = e ? (e.status || parseInt(e.statusCode, 10) || 0) : 0;
            var dup = e && (st === 409 || String(e.statusCode) === '409' || /exist|duplicate/i.test(e.message || ''));
            if (e && !dup) {
              if (!st || st >= 500 || st === 408 || st === 429) throw SyncError({ kind: 'network', message: e.message || 'Upload failed' });
              if (st === 401) throw SyncError({ kind: 'auth', message: e.message });
              f.failed = true; self.files[path] = { uploaded: false, failed: true };
              var list = (self.meta.rejected || []).concat([{ table: 'photo', id: path, at: new Date().toISOString(), message: e.message, label: path }]).slice(-50);
              self.problem('rejected', 'A photo upload was refused: ' + (e.message || ('HTTP ' + st)), 'photo path ' + path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '…') + ' · HTTP ' + st);
              return tx(self.db, 'files', 'readwrite', function (t) { t.objectStore('files').put(f); }).then(function () { return self.setMeta('rejected', list); });
            }
            f.uploaded = true; self.files[path] = { uploaded: true };
            return tx(self.db, 'files', 'readwrite', function (t) { t.objectStore('files').put(f); }).then(function () { self.emit('status'); });
          }, function (e) { throw SyncError({ kind: 'network', message: e.message }); });
        });
      });
    }, Promise.resolve());
  };
  SyncStore.prototype.rejected = function () { return this.meta.rejected || []; };
  // Tell the app about a real failure (never plain "no service"). app.js files an automatic bug report from it. Never throws.
  SyncStore.prototype.problem = function (what, message, detail) { try { if (this.onProblem) this.onProblem(what, message, detail); } catch (e) { } };

  // Save a local change (insert/update/soft delete) and queue it for upload.
  // op: 'upsert' (default) or 'insert' (insert-only, used for employees' log entries).
  SyncStore.prototype.save = function (table, row, op) {
    var self = this;
    row = Object.assign({}, row);
    if (!row.id) row.id = uuid();
    if (row.deleted == null) row.deleted = false;
    if (!row.created_at && table !== 'settings') row.created_at = new Date().toISOString();
    row.updated_at = stamp();
    (this.data[table] = this.data[table] || {})[row.id] = row;
    var key = table + ':' + row.id, prev = this.outbox[key];
    var item = { key: key, table: table, id: row.id, op: prev && prev.op === 'insert' ? 'insert' : (op || 'upsert'), at: row.updated_at, seq: prev ? prev.seq : Date.now() + Math.random() };
    this.outbox[key] = item;
    return tx(this.db, [table, 'outbox'], 'readwrite', function (t) { if (t.objectStoreNames.contains(table)) t.objectStore(table).put(row); if (t.objectStoreNames.contains('outbox')) t.objectStore('outbox').put(item); })
      .then(function () { self.emit('local'); return row; });
  };
  // Change a row locally only (no upload) — used for effects the server applies itself (e.g. a log moving a schedule's "last done").
  SyncStore.prototype.saveLocal = function (table, row) {
    (this.data[table] = this.data[table] || {})[row.id] = row;
    return tx(this.db, table, 'readwrite', function (t) { if (t.objectStoreNames.contains(table)) t.objectStore(table).put(row); });
  };
  SyncStore.prototype.remove = function (table, id) { var r = this.data[table] && this.data[table][id]; if (!r) return Promise.resolve(); return this.save(table, Object.assign({}, r, { deleted: true })); };
  // drop photos/PDFs that belonged to a just-deleted record (local copy now; storage when online)
  SyncStore.prototype.removeFiles = function (paths) {
    var self = this, list = (paths || []).filter(Boolean);
    if (!list.length) return Promise.resolve();
    return list.reduce(function (p, path) {
      return p.then(function () {
        if (self.urls[path]) { try { URL.revokeObjectURL(self.urls[path]); } catch (e) { } delete self.urls[path]; }
        delete self.files[path];
        var local = tx(self.db, 'files', 'readwrite', function (t) { t.objectStore('files').delete(path); });
        var remote = Promise.resolve();
        if (self.client && typeof navigator !== 'undefined' && navigator.onLine !== false) {
          remote = self.client.storage.from(bucketFor(path)).remove([path]).catch(function () { });
        }
        return Promise.all([local, remote]);
      });
    }, Promise.resolve()).then(function () { self.emit('local'); });
  };


  // Wipe everything on this device (used on log out / account switch).
  SyncStore.prototype.clearAll = function () {
    var self = this;
    this.data = {}; this.outbox = {}; this.meta = {}; this.files = {}; this.state.lastSync = null;
    Object.keys(this.urls).forEach(function (k) { URL.revokeObjectURL(self.urls[k]); }); this.urls = {};
    var all = TABLES.concat(['outbox', 'meta', 'files']);
    return tx(this.db, all, 'readwrite', function (t) { all.forEach(function (s) { if (t.objectStoreNames.contains(s)) t.objectStore(s).clear(); }); })
      .then(function () { self.emit('change'); });
  };

  // ---------- sync ----------
  function classify(res) {
    var e = res.error, st = res.status || 0;
    if (!e) return null;
    var msg = (e.message || '') + ' ' + (e.details || '');
    if (!st || st >= 500 || st === 408 || st === 429 || /fetch|network|load failed|timed? ?out/i.test(msg)) return { kind: 'network', message: e.message || 'Network error' };
    if (st === 401 || e.code === 'PGRST301' || e.code === 'PGRST303' || /jwt/i.test(msg)) return { kind: 'auth', message: e.message };
    return { kind: 'rejected', code: e.code, message: e.message || ('HTTP ' + st) };
  }
  function SyncError(c) { var e = new Error(c.message); e.kind = c.kind; return e; }
  function payload(table, row) {
    var o = {}, def = DEFAULTS[table] || {};
    COLUMNS[table].forEach(function (c) { var v = row[c]; if (v == null && def[c] !== undefined) v = def[c]; o[c] = v === undefined ? (c === 'deleted' ? false : null) : v; });
    if (o.created_at === null) delete o.created_at; // let the server fill it
    return o;
  }

  SyncStore.prototype.setPhase = function (phase, error) { this.state.phase = phase; this.state.error = error || null; this.emit('status'); };

  SyncStore.prototype.sync = function (opts) {
    var self = this; opts = opts || {};
    if (this.syncing) return this.syncing;
    if (!this.client) { this.setPhase('unconfigured'); return Promise.resolve(false); }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { this.setPhase('offline'); return Promise.resolve(false); }
    this.setPhase('syncing');
    this.syncing = this.ensureSession()
      .then(function () { return self.pushFiles(); })
      .then(function () { return self.push(); })
      .then(function () { return self.flushLeaves(); }) // Leave unit: office assignments the driver left (offline leaves wait here)
      .then(function () { return self.pull(opts.full); })
      .then(function (changed) { return self.reapplyLeaves().then(function () { return changed; }); })
      .then(function (changed) {
        var now = new Date().toISOString(); self.state.lastSync = now;
        return self.setMeta('lastSync', now).then(function () { self.setPhase('synced'); if (changed) self.emit('change'); return true; });
      })
      .catch(function (e) {
        console.warn('sync failed:', e && e.message);
        self.setPhase(e.kind === 'auth' ? 'auth' : e.kind === 'network' ? 'offline' : 'error', e.message);
        if (e.kind !== 'auth' && e.kind !== 'network') self.problem('sync', e && e.message, e && e.stack);
        return false;
      })
      .then(function (r) { self.syncing = null; return r; });
    return this.syncing;
  };
  // Leave unit: queued calls to leave_unit(unit, left_at). Kept in meta so they survive closing the app.
  SyncStore.prototype.queueLeave = function (unitId, at) {
    var list = (this.meta.leaveUnits || []).filter(function (x) { return x.id !== unitId; }).concat([{ id: unitId, at: at }]);
    return this.setMeta('leaveUnits', list);
  };
  SyncStore.prototype.pendingLeaves = function () { return this.meta.leaveUnits || []; };
  SyncStore.prototype.flushLeaves = function () {
    var self = this, list = (this.meta.leaveUnits || []).slice();
    return list.reduce(function (p, item) {
      return p.then(function () {
        return self.client.rpc('leave_unit', { p_unit_id: item.id, p_left_at: item.at }).then(function (res) {
          var c = classify(res);
          if (c && c.kind !== 'rejected') throw SyncError(c); // offline / server down: keep it and try next sync
          if (c && (c.code === 'PGRST202' || c.code === '42883')) return; // leave_unit not on the server yet: keep it and try next sync
          if (c) self.problem('rejected', 'The server refused leaving a unit: ' + c.message, 'leave_unit · code ' + (c.code || '—'));
          var left = (self.meta.leaveUnits || []).filter(function (x) { return !(x.id === item.id && x.at === item.at); });
          return self.setMeta('leaveUnits', left);
        });
      });
    }, Promise.resolve());
  };
  // a pull brings the server copy back; while a leave is still waiting to upload, keep showing the unit as left
  SyncStore.prototype.reapplyLeaves = function () {
    var self = this, uid = this.keepProfileId(), jobs = Promise.resolve();
    (this.meta.leaveUnits || []).forEach(function (item) {
      jobs = jobs.then(function () {
        var u = self.data.units && self.data.units[item.id];
        if (u && uid && u.driver_id === uid) return self.saveLocal('units', Object.assign({}, u, { driver_id: null }));
      });
    });
    return jobs;
  };
  SyncStore.prototype.ensureSession = function () {
    var c = this.client;
    return c.auth.getSession().then(function (r) {
      var s = r && r.data && r.data.session;
      if (r && r.error) { var st = r.error.status; throw SyncError(!st || st >= 500 ? { kind: 'network', message: r.error.message } : { kind: 'auth', message: r.error.message }); }
      if (!s) throw SyncError({ kind: 'auth', message: 'Not signed in' });
      // token expired (e.g. after days offline): refresh now that we are online
      if (s.expires_at && s.expires_at * 1000 < Date.now() + 30000) {
        return c.auth.refreshSession().then(function (rr) {
          if (rr.error) throw SyncError(/fetch|network/i.test(rr.error.message) || !rr.error.status ? { kind: 'network', message: rr.error.message } : { kind: 'auth', message: rr.error.message });
        });
      }
    }, function (e) { throw SyncError({ kind: 'network', message: e.message }); });
  };

  SyncStore.prototype.push = function () {
    var self = this, pushed = {};
    var seq = Promise.resolve();
    PUSH_ORDER.forEach(function (table) {
      seq = seq.then(function () {
        var items = Object.keys(self.outbox).map(function (k) { return self.outbox[k]; }).filter(function (i) { return i.table === table; }).sort(function (a, b) { return a.seq - b.seq; });
        if (!items.length) return;
        pushed[table] = items.map(function (i) { return i.id; });
        var ins = items.filter(function (i) { return i.op === 'insert'; }), upd = items.filter(function (i) { return i.op === 'update'; }), ups = items.filter(function (i) { return i.op !== 'insert' && i.op !== 'update'; });
        return self.pushUpserts(table, ups).then(function () { return self.pushInserts(table, ins); }).then(function () { return self.pushUpdates(table, upd); });
      });
    });
    // read back what we pushed: the server may have kept a newer version (last-write-wins) or changed related rows
    return seq.then(function () {
      var s2 = Promise.resolve();
      Object.keys(pushed).forEach(function (t) { s2 = s2.then(function () { return self.refetch(t, pushed[t]); }); });
      return s2;
    });
  };
  SyncStore.prototype.pushUpserts = function (table, items) {
    var self = this, chunks = [];
    for (var i = 0; i < items.length; i += CHUNK) chunks.push(items.slice(i, i + CHUNK));
    return chunks.reduce(function (p, ch) {
      return p.then(function () {
        var rows = ch.map(function (it) { var r = self.data[table] && self.data[table][it.id]; return r ? payload(table, r) : null; });
        var live = ch.filter(function (_, k) { return rows[k]; }); rows = rows.filter(Boolean);
        if (!rows.length) return self.dequeue(ch);
        return self.client.from(table).upsert(rows, { onConflict: 'id' }).then(function (res) {
          var c = classify(res);
          if (!c) return self.dequeue(live);
          if (c.kind !== 'rejected') throw SyncError(c);
          // one bad row: retry one by one so the good ones still go through
          return live.reduce(function (p2, it) {
            return p2.then(function () {
              return self.client.from(table).upsert([payload(table, self.data[table][it.id])], { onConflict: 'id' }).then(function (r1) {
                var c1 = classify(r1);
                if (!c1) return self.dequeue([it]);
                if (c1.kind !== 'rejected') throw SyncError(c1);
                return self.reject(it, c1);
              });
            });
          }, Promise.resolve());
        });
      });
    }, Promise.resolve());
  };
  SyncStore.prototype.pushInserts = function (table, items) {
    var self = this;
    return items.reduce(function (p, it) {
      return p.then(function () {
        var r = self.data[table] && self.data[table][it.id]; if (!r) return self.dequeue([it]);
        return self.client.from(table).insert([payload(table, r)]).then(function (res) {
          var c = classify(res);
          if (!c || (c.kind === 'rejected' && c.code === '23505')) return self.dequeue([it]); // 23505 = already uploaded earlier (reply was lost)
          if (c.kind !== 'rejected') throw SyncError(c);
          return self.reject(it, c);
        });
      });
    }, Promise.resolve());
  };
  // update-only (a row someone else created, e.g. a corrective action assigned to you): PATCH, never insert
  SyncStore.prototype.pushUpdates = function (table, items) {
    var self = this;
    return items.reduce(function (p, it) {
      return p.then(function () {
        var r = self.data[table] && self.data[table][it.id]; if (!r) return self.dequeue([it]);
        var body = payload(table, r); delete body.id; delete body.created_at;
        return self.client.from(table).update(body).eq('id', it.id).then(function (res) {
          var c = classify(res);
          if (!c) return self.dequeue([it]);
          if (c.kind !== 'rejected') throw SyncError(c);
          return self.reject(it, c);
        });
      });
    }, Promise.resolve());
  };
  // remove from outbox, unless the row was edited again while uploading
  SyncStore.prototype.dequeue = function (items) {
    var self = this, gone = [];
    items.forEach(function (it) { var cur = self.outbox[it.key]; if (cur && cur.at === it.at) { delete self.outbox[it.key]; gone.push(it.key); } });
    if (!gone.length) return Promise.resolve();
    return tx(this.db, 'outbox', 'readwrite', function (t) { if (!t.objectStoreNames.contains('outbox')) return; gone.forEach(function (k) { t.objectStore('outbox').delete(k); }); }).then(function () { self.emit('status'); });
  };
  SyncStore.prototype.reject = function (it, c) {
    var self = this, row = this.data[it.table] && this.data[it.table][it.id];
    var list = (this.meta.rejected || []).concat([{ table: it.table, id: it.id, at: new Date().toISOString(), message: c.message, code: c.code || null,
      label: row ? (row.unit_number || row.item_label || row.name || row.title || row.topic || row.job || row.ticket_type || row.work_done || row.driver_name || row.company_name || (it.table === 'incidents' ? 'Incident report' : '') || it.id) : it.id }]).slice(-50);
    if (it.table !== 'bug_reports') this.problem('rejected', 'The server refused a ' + it.table + ' record: ' + c.message, 'table ' + it.table + ' · code ' + (c.code || '—')); // never report a refused bug report (no loop)
    return this.dequeue([it]).then(function () { return self.setMeta('rejected', list); });
  };
  SyncStore.prototype.clearRejected = function () { var s = this; return this.setMeta('rejected', []).then(function () { s.emit('status'); }); };

  SyncStore.prototype.refetch = function (table, ids) {
    var self = this, chunks = [];
    for (var i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
    return chunks.reduce(function (p, ch) {
      return p.then(function () {
        return self.client.from(table).select('*').in('id', ch).then(function (res) {
          var c = classify(res); if (c) { if (c.kind === 'rejected') return; throw SyncError(c); }
          var found = {}; (res.data || []).forEach(function (r) { found[r.id] = 1; });
          // rows the server refused and does not have: drop the local copy
          var missing = ch.filter(function (id) { return !found[id] && !self.outbox[table + ':' + id]; });
          return self.merge(table, (res.data || []).concat(missing.map(function (id) { return { id: id, deleted: true, _gone: true }; })));
        });
      });
    }, Promise.resolve());
  };
  // apply server rows locally; rows with a pending local change are left alone (they will be pushed)
  SyncStore.prototype.merge = function (table, rows) {
    var self = this, put = [], del = [];
    rows.forEach(function (r) {
      if (self.outbox[table + ':' + r.id]) return;
      var m = self.data[table] = self.data[table] || {};
      if (r.deleted) { if (m[r.id]) { delete m[r.id]; del.push(r.id); } }
      else { m[r.id] = r; put.push(r); }
    });
    if (!put.length && !del.length) return Promise.resolve(0);
    return tx(this.db, table, 'readwrite', function (t) { if (!t.objectStoreNames.contains(table)) return 0; var s = t.objectStore(table); put.forEach(function (r) { s.put(r); }); del.forEach(function (id) { s.delete(id); }); })
      .then(function () { return put.length + del.length; });
  };
  // The signed-in person (never drop their local profile, even if a pull misses it).
  SyncStore.prototype.keepProfileId = function () {
    return (this.meta.identity && this.meta.identity.id) || this.meta.owner || null;
  };
  // Remove a local-only row from memory and IndexedDB. Does not upload. Will not drop the signed-in profile.
  SyncStore.prototype.dropLocal = function (table, id) {
    var self = this, keep = this.keepProfileId();
    if (table === 'profiles' && keep && id === keep) return Promise.resolve(false);
    var m = this.data[table];
    if (m) delete m[id];
    return tx(this.db, table, 'readwrite', function (t) { if (t.objectStoreNames.contains(table)) t.objectStore(table).delete(id); })
      .then(function () { self.emit('change'); return true; });
  };
  // After a full re-download: drop local rows the server no longer has.
  // Skip unsynced outbox edits and the signed-in user's profile.
  SyncStore.prototype.pruneMissing = function (table, seen) {
    var self = this, keep = this.keepProfileId(), local = this.data[table] || {};
    var gone = Object.keys(local).filter(function (id) {
      if (seen[id]) return false;
      if (self.outbox[table + ':' + id]) return false;
      if (table === 'profiles' && keep && id === keep) return false;
      return true;
    });
    if (!gone.length) return Promise.resolve(0);
    return this.merge(table, gone.map(function (id) { return { id: id, deleted: true, _gone: true }; }));
  };
  SyncStore.prototype.ownScopeId = function () {
    var idn = this.meta.identity;
    return idn && idn.id && idn.role && idn.role !== 'admin' ? idn.id : null;
  };
  SyncStore.prototype.leaseScope = function () {
    var idn = this.meta.identity;
    return !!(idn && idn.id && idn.role !== 'admin' && idn.lease_admin && idn.lease_operator);
  };
  SyncStore.prototype.purgeNotMine = function (table, col, me) {
    var local = this.data[table] || {}, self = this;
    var gone = Object.keys(local).filter(function (id) { return local[id] && local[id][col] !== me && !self.outbox[table + ':' + id]; });
    return gone.length ? this.merge(table, gone.map(function (id) { return { id: id, deleted: true, _gone: true }; })) : Promise.resolve(0);
  };
  SyncStore.prototype.pull = function (full) {
    var self = this, changed = 0, me = this.ownScopeId();
    var scopeVer = 2, prev = this.meta[OWN_SCOPE_KEY], firstScoped = !!me && prev !== scopeVer, widened = !me && !!prev;
    if (firstScoped || widened) full = true; // pick up newly shared rows (or everything, if they became an admin)
    var lease = !!me && this.leaseScope(), leaseFlip = !!me && (this.meta[LEASE_SCOPE_KEY] || false) !== lease;
    if (leaseFlip) full = true; // lease admin switched on or off: re-read everything so the phone holds exactly what he may see now
    return TABLES.reduce(function (p, table) {
      return p.then(function () {
        if (!hasStore(self.db, table)) return;
        var ownCol = me ? OWN_COLUMN[table] : null;
        if (ownCol && lease && LEASE_WIDE[table]) return pullTable(table, null);
        if (ownCol) { return self.purgeNotMine(table, ownCol, me).then(function (n) { changed += n; return pullTable(table, ownCol); }); }
        return pullTable(table, null);
      });
    }, Promise.resolve()).then(function () { return leaseFlip ? self.setMeta(LEASE_SCOPE_KEY, lease) : null; }).then(function () { return firstScoped ? self.setMeta(OWN_SCOPE_KEY, scopeVer) : (widened ? self.setMeta(OWN_SCOPE_KEY, false) : null); }).then(function () { return changed; });
    function pullTable(table, ownCol) {
      return Promise.resolve().then(function () {
        // Profiles and worker_names are few, and a hard-deleted user never appears in an incremental
        // cursor, so a stale local "ghost" would otherwise stay on the device until
        // someone taps Re-download everything. Reconcile both on every pull.
        // The two driver rate views and driver_ticket_pay are small too, and change the moment the office turns
        // "Can see rates" on or off for someone: a full pull lets the phone drop the rates (or pay rows) it already holds.
        var fullThis = !!full || table === 'profiles' || table === 'worker_names' || table === 'driver_line_haul_lanes' || table === 'driver_customer_pay_rates' || table === 'driver_ticket_pay';
        var cur = fullThis ? null : self.meta['cursor:' + table], since = cur ? new Date(Date.parse(cur) - OVERLAP_MS).toISOString() : null, max = cur;
        var seen = fullThis ? {} : null;
        var page = function (off) {
          var q = self.client.from(table).select('*');
          if (ownCol) q = q.eq(ownCol, me);
          if (since) q = q.gt('synced_at', since);
          return q.order('synced_at', { ascending: true }).order('id', { ascending: true }).range(off, off + PAGE - 1).then(function (res) {
            var c = classify(res); if (c) throw SyncError(c);
            var rows = res.data || [];
            rows.forEach(function (r) { if (!max || r.synced_at > max) max = r.synced_at; if (seen) seen[r.id] = 1; });
            return self.merge(table, rows).then(function (n) { changed += n; if (rows.length === PAGE) return page(off + PAGE); });
          });
        };
        return page(0).then(function () {
          var next = seen ? self.pruneMissing(table, seen).then(function (n) { changed += n; }) : Promise.resolve();
          return next.then(function () { if (max && max !== cur) return self.setMeta('cursor:' + table, max); });
        });
      });
    }
  };

  root.FleetSync = { SyncStore: SyncStore, uuid: uuid, COLUMNS: COLUMNS, TABLES: TABLES, IDB_VERSION: IDB_VERSION, BUCKET: BUCKET, SAFETY_BUCKET: SAFETY_BUCKET, BUG_BUCKET: BUG_BUCKET, bucketFor: bucketFor };
})(typeof window !== 'undefined' ? window : globalThis);
