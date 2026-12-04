// Email Chad (chad@justall.ca) when a bug report is saved in the fleet app.
// Mail bot can then forward that message to the app bot to fix.
// Prepared only; do not deploy until approved.
//
// Email method: there is no Resend, SMTP or other transactional mailer in this
// project today. Invite and password emails use Supabase Auth's built-in mailer
// (and even those currently return a copyable link instead of sending). That
// mailer cannot send a custom "bug report" message.
//
// To actually send mail, set these secrets on the project before deploying:
//   RESEND_API_KEY   a Resend API key (https://resend.com)
//   RESEND_FROM      a verified from-address, e.g. "Anarchy Fleet App <bot@justall.ca>"
// Optional:
//   BUG_REPORT_TO    defaults to chad@justall.ca
// Then deploy this function to project tzwmnqymsfveqyjsnblm (needs the owner's approval).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const DEFAULT_TO = "chad@justall.ca";

function corsHeaders(req: Request) {
  const origin = req.headers.get("Origin") || "";
  const allow = !origin ||
      origin === "https://chad514.github.io" ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
    ? (origin || "*")
    : "https://chad514.github.io";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };
}

function json(req: Request, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders(req) });
}

function shortTitle(row: { title?: string | null; what_went_wrong?: string | null }) {
  const raw = String(row.title || row.what_went_wrong || "Bug report").replace(/\s+/g, " ").trim();
  return raw.length > 70 ? raw.slice(0, 67) + "…" : raw;
}

function escapeHtml(v: unknown) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => (
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c]
  ));
}

function bodyText(row: Record<string, unknown>, shot: string | null) {
  const lines = [
    "A bug report was submitted in the Anarchy Logistics fleet app.",
    "",
    "Reported by: " + (row.reporter_name || "—") + (row.reporter_email ? " (" + row.reporter_email + ")" : ""),
    "When: " + String(row.created_at || ""),
    "Page: " + String(row.page || "—"),
    "App version: " + String(row.app_version || "—"),
    "Device: " + String(row.device || "—"),
    "",
    "What went wrong:",
    String(row.what_went_wrong || "—"),
  ];
  if (row.steps) {
    lines.push("", "Steps:", String(row.steps));
  }
  lines.push("", "Screenshot: " + (shot || "none attached"));
  lines.push("", "Open Bug reports in the app to mark it fixed.");
  return lines.join("\n");
}

function bodyHtml(row: Record<string, unknown>, shot: string | null) {
  const rowLine = (label: string, value: unknown) =>
    "<tr><th style=\"text-align:left;padding:4px 12px 4px 0;color:#555;vertical-align:top;white-space:nowrap\">" +
    escapeHtml(label) + "</th><td style=\"padding:4px 0\">" + escapeHtml(value == null || value === "" ? "—" : value) + "</td></tr>";
  const block = (label: string, value: unknown) =>
    "<p style=\"margin:16px 0 4px;font-weight:600\">" + escapeHtml(label) + "</p>" +
    "<p style=\"margin:0;white-space:pre-wrap\">" + escapeHtml(value == null || value === "" ? "—" : value) + "</p>";
  const shotHtml = shot
    ? "<p style=\"margin:16px 0 4px;font-weight:600\">Screenshot</p><p style=\"margin:0\"><a href=\"" + escapeHtml(shot) + "\">Open screenshot</a></p>"
    : "<p style=\"margin:16px 0 0;color:#555\">No screenshot was attached.</p>";
  return "<div style=\"font:16px/1.45 system-ui,sans-serif;color:#1a1a1a;max-width:640px\">" +
    "<p>A bug report was submitted in the Anarchy Logistics fleet app.</p>" +
    "<table style=\"border-collapse:collapse\">" +
    rowLine("Reported by", String(row.reporter_name || "—") + (row.reporter_email ? " (" + row.reporter_email + ")" : "")) +
    rowLine("When", row.created_at) +
    rowLine("Page", row.page) +
    rowLine("App version", row.app_version) +
    rowLine("Device", row.device) +
    "</table>" +
    block("What went wrong", row.what_went_wrong) +
    (row.steps ? block("Steps", row.steps) : "") +
    shotHtml +
    "<p style=\"margin:24px 0 0;color:#555;font-size:14px\">Open Bug reports in the app to mark it fixed.</p>" +
    "</div>";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { ok: false, error: "POST only" });

  const url = Deno.env.get("SUPABASE_URL") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!url || !service) return json(req, 500, { ok: false, error: "Server is missing auth settings." });

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return json(req, 401, { ok: false, error: "Not signed in." });
  }

  const userClient = createClient(url, anon || service, { global: { headers: { Authorization: authHeader } } });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData.user) return json(req, 401, { ok: false, error: "Not signed in." });

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { body = {}; }
  const id = String(body.id || "").trim();
  if (!/^[0-9a-fA-F-]{36}$/.test(id)) return json(req, 400, { ok: false, error: "A report id is required." });

  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: profile } = await admin
    .from("profiles")
    .select("id, role, active, deleted")
    .eq("id", userData.user.id)
    .maybeSingle();
  if (!profile || !profile.active || profile.deleted) {
    return json(req, 403, { ok: false, error: "Not allowed." });
  }

  const { data: row, error: rowErr } = await admin.from("bug_reports").select("*").eq("id", id).maybeSingle();
  if (rowErr) return json(req, 500, { ok: false, error: "Could not load that report." });
  if (!row || row.deleted) return json(req, 404, { ok: false, error: "That report was not found." });
  if (row.reported_by !== userData.user.id && profile.role !== "admin") {
    return json(req, 403, { ok: false, error: "Not allowed." });
  }

  if (row.emailed_at) {
    return json(req, 200, { ok: true, emailed: true, already: true, id });
  }

  let shot: string | null = null;
  if (row.screenshot_path) {
    const signed = await admin.storage.from("bug-reports").createSignedUrl(String(row.screenshot_path), 60 * 60 * 24 * 7);
    if (signed.data && signed.data.signedUrl) shot = signed.data.signedUrl;
  }

  const apiKey = (Deno.env.get("RESEND_API_KEY") || "").trim();
  const from = (Deno.env.get("RESEND_FROM") || "").trim();
  const to = (Deno.env.get("BUG_REPORT_TO") || DEFAULT_TO).trim() || DEFAULT_TO;
  if (!apiKey || !from) {
    const message = "No email provider is configured. Set RESEND_API_KEY and RESEND_FROM on the Supabase project, then redeploy send-bug-report.";
    await admin.from("bug_reports").update({ email_error: message, updated_at: new Date().toISOString() }).eq("id", id);
    return json(req, 200, { ok: false, emailed: false, id, code: "email_not_configured", error: message });
  }

  const subject = "Fleet app bug report: " + shortTitle(row);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      text: bodyText(row, shot),
      html: bodyHtml(row, shot),
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    const message = "Resend could not send the email (" + res.status + "). " + detail.slice(0, 300);
    await admin.from("bug_reports").update({ email_error: message, updated_at: new Date().toISOString() }).eq("id", id);
    return json(req, 200, { ok: false, emailed: false, id, code: "mail_error", error: message });
  }

  const now = new Date().toISOString();
  await admin.from("bug_reports").update({ emailed_at: now, email_error: null, updated_at: now }).eq("id", id);
  return json(req, 200, { ok: true, emailed: true, id });
});
