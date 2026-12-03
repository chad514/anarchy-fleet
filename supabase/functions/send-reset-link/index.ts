// Public (no JWT): issue one recovery link for Forgot password.
// Does not also call resetPasswordForEmail / recover — that would mint a
// second token and the default mailer still uses a preview-consumable
// /auth/v1/verify URL. Prepared only; do not deploy until approved.
// This function never returns the link to the browser (anyone could request
// a reset for a known email). Deliver the click-through URL by email, or
// paste the Recovery template in supabase/email-templates/recovery.html
// into the Supabase dashboard and use resetPasswordForEmail instead.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const APP_URL = "https://chad514.github.io/anarchy-fleet/";
const ALLOWED_REDIRECTS = [
  "https://chad514.github.io/anarchy-fleet",
  "https://chad514.github.io/anarchy-fleet/",
  "https://chad514.github.io/anarchy-fleet/index.html",
];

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

function redirectTo(body: Record<string, unknown>) {
  const raw = String(body.redirectTo || "").trim();
  const noHash = raw.split("#")[0].split("?")[0];
  const trimmed = noHash.replace(/index\.html$/, "");
  if (ALLOWED_REDIRECTS.includes(noHash) || ALLOWED_REDIRECTS.includes(trimmed) || ALLOWED_REDIRECTS.includes(trimmed + "/")) {
    return trimmed.endsWith("/") ? trimmed : trimmed + "/";
  }
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(noHash)) {
    return trimmed.endsWith("/") ? trimmed : trimmed + "/";
  }
  return APP_URL;
}

function clickThroughLink(redirect: string, hashed: string, typ: string, email: string) {
  const base = redirect.endsWith("/") ? redirect : redirect + "/";
  const q = "th=" + encodeURIComponent(hashed) + "&type=" + encodeURIComponent(typ) +
    (email ? "&email=" + encodeURIComponent(email) : "");
  return base + "#/signin-link?" + q;
}

function hashedToken(data: unknown) {
  const d = data as { properties?: { hashed_token?: string; action_link?: string }; hashed_token?: string; action_link?: string };
  let th = String(d?.properties?.hashed_token || d?.hashed_token || "");
  if (!th) {
    const action = d?.properties?.action_link || d?.action_link || "";
    try { th = new URL(String(action)).searchParams.get("token") || ""; } catch { /* ignore */ }
  }
  return th;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { ok: false, error: "POST only" });

  const url = Deno.env.get("SUPABASE_URL") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!url || !service) return json(req, 500, { ok: false, error: "Server is missing auth settings." });

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { body = {}; }
  const email = String(body.email || "").trim().toLowerCase();
  if (!email || !email.includes("@")) return json(req, 400, { ok: false, error: "A valid email is required." });
  const redirect = redirectTo(body);

  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

  // Always return the same ok payload so we do not reveal whether the email exists.
  // The click-through URL is only for a mailer (not returned to the client).
  try {
    const { data, error } = await admin.auth.admin.generateLink({
      type: "recovery",
      email,
      options: { redirectTo: redirect },
    });
    if (!error) {
      const th = hashedToken(data);
      if (th) clickThroughLink(redirect, th, "recovery", email);
    }
  } catch {
    // swallow — same response either way
  }

  return json(req, 200, { ok: true });
});
