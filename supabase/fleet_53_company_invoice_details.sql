-- fleet_53_company_invoice_details
-- NOT APPLIED. Sample only (branch sample/work-orders-invoice), prepared for Chad's approval.
--
-- Chad 2026-12-15: add the GST number and company address (Settings, admin only) and print them on the
-- work-order shop invoice header.
--
-- ONLY ADDS two optional columns to public.settings (nothing else changes; settings stays readable by members
-- and writable by admins, as before):
--   gst_number       the company's GST / business number, as it should be printed
--   company_address  the company's mailing address (one or more lines)
--
-- Pre-fill (only from Anarchy Logistics Ltd's own invoices):
--   GST / business number  729736512 RT0001                      -- the normal order; the Nordic invoices print it after "GST:" (cell G5) as "RT0001729736512" on Anarchy's
--                                                                contractor invoices to Nordic Energy, e.g.
--                                                                /workspace/nordic-export/templates/2026-10 ContractorInvoice_AnarchyLogisticsLtd_.xlsx
--   company address        9716 62 Ave, Grande Prairie, AB, T8W 2J4  -- same invoices (cell B3), and the Nordic payment
--                                                                advice /workspace/nordic-pdfs/ANARCHY.pdf page 1
-- Filled in only where the column is still empty, so a value the office typed is never overwritten.
-- Safe to run twice.

alter table public.settings add column if not exists gst_number text;
alter table public.settings add column if not exists company_address text;

update public.settings set gst_number = '729736512 RT0001'
 where id = 'company' and (gst_number is null or btrim(gst_number) = '');

update public.settings set company_address = E'9716 62 Ave\nGrande Prairie, AB, T8W 2J4'
 where id = 'company' and (company_address is null or btrim(company_address) = '');
