// Admin-only: send a sign-in invite email, or return a copyable sign-in link.
// The service role key stays on the server; the browser never sees it.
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

function normalizeEmail(v: unknown) {
  return String(v || "").trim().toLowerCase();
}

function isEmail(v: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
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

function mailHint(err: unknown) {
  const e = err as { code?: string; error_code?: string; message?: string; status?: number };
  const code = String(e?.code || e?.error_code || "");
  const msg = String(e?.message || err || "Email could not be sent");
  if (code === "email_address_not_authorized" || /not authorized/i.test(msg)) {
    return {
      code: "email_address_not_authorized",
      message: "Supabase's built-in mailer can only email project team members. Copy the sign-in link and send it yourself, or add custom SMTP in the Supabase dashboard (Authentication → Emails).",
    };
  }
  if (code === "over_email_send_rate_limit" || e?.status === 429 || /rate limit/i.test(msg)) {
    return {
      code: "over_email_send_rate_limit",
      message: "Email sending is rate-limited (the built-in mailer allows only a few messages per hour). Copy the sign-in link and send it yourself, or set up custom SMTP and raise the limit under Authentication → Rate Limits.",
    };
  }
  return { code: code || "mail_error", message: msg };
}

function hashedToken(data: unknown) {
  const d = data as { properties?: { hashed_token?: string }; hashed_token?: string };
  return String(d?.properties?.hashed_token || d?.hashed_token || "");
}

function generateType(data: unknown, fallback: string) {
  const d = data as {
    properties?: { verification_type?: string; action_link?: string };
    verification_type?: string;
    action_link?: string;
  };
  const props = d?.properties || {};
  let typ = String(props.verification_type || d?.verification_type || fallback || "magiclink");
  const action = String(props.action_link || d?.action_link || "");
  if (action) {
    try {
      const t = new URL(action).searchParams.get("type");
      if (t) typ = t;
    } catch { /* ignore */ }
  }
  if (typ === "signup") typ = "invite";
  return typ;
}

function tokenFromActionLink(data: unknown) {
  const d = data as { properties?: { action_link?: string }; action_link?: string };
  const action = d?.properties?.action_link || d?.action_link || "";
  if (!action) return "";
  try { return new URL(action).searchParams.get("token") || ""; } catch { return ""; }
}

function clickThroughLink(redirect: string, hashed: string, typ: string, email: string) {
  const base = redirect.endsWith("/") ? redirect : redirect + "/";
  const q = "th=" + encodeURIComponent(hashed) + "&type=" + encodeURIComponent(typ) +
    (email ? "&email=" + encodeURIComponent(email) : "");
  return base + "#/signin-link?" + q;
}

async function findUserByEmail(admin: ReturnType<typeof createClient>, email: string) {
  const api = admin.auth.admin as {
    getUserByEmail?: (email: string) => Promise<{ data: { user?: unknown } | null; error: { message?: string } | null }>;
    listUsers: (opts: { page: number; perPage: number }) => Promise<{ data: { users?: { email?: string }[] }; error: unknown }>;
  };
  if (typeof api.getUserByEmail === "function") {
    const { data, error } = await api.getUserByEmail(email);
    if (data && (data as { user?: unknown }).user) return (data as { user: unknown }).user;
    if (error && !/not found|unable to find|user not found/i.test(String(error.message || ""))) throw error;
    return null;
  }
  const { data, error } = await api.listUsers({ page: 1, perPage: 1000 });
  if (error) throw error;
  return (data?.users || []).find((u) => String(u.email || "").toLowerCase() === email) || null;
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

  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: profile, error: profErr } = await admin
    .from("profiles")
    .select("id, role, active, deleted")
    .eq("id", userData.user.id)
    .maybeSingle();
  if (profErr) return json(req, 500, { ok: false, error: "Could not check admin permission." });
  if (!profile || profile.role !== "admin" || !profile.active || profile.deleted) {
    return json(req, 403, { ok: false, error: "Admins only." });
  }

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { body = {}; }
  const email = normalizeEmail(body.email);
  if (!isEmail(email)) return json(req, 400, { ok: false, error: "A valid email is required." });
  const action = String(body.action || "invite");
  const fullName = String(body.full_name || body.name || "").trim();
  const role = body.role === "admin" ? "admin" : "employee";
  const redirect = redirectTo(body);
  const profileId = String(body.profile_id || "").trim();

  let targetProfile: { id: string; email: string | null; full_name: string | null; role: string } | null = null;
  if (profileId) {
    const { data, error } = await admin.from("profiles").select("id, email, full_name, role").eq("id", profileId).maybeSingle();
    if (error) return json(req, 500, { ok: false, error: "Could not load that employee." });
    if (!data) return json(req, 404, { ok: false, error: "That employee was not found." });
    targetProfile = data;
  }
  if (!targetProfile) {
    const { data } = await admin.from("profiles").select("id, email, full_name, role").eq("email", email).eq("deleted", false).maybeSingle();
    if (data) targetProfile = data;
  }

  // Upsert the pre-approval row so a brand-new invite still activates on first sign-up.
  const { error: invErr } = await admin.from("invites").upsert({
    email,
    full_name: fullName || targetProfile?.full_name || null,
    role: role || targetProfile?.role || "employee",
    invited_by: userData.user.id,
  });
  if (invErr) return json(req, 400, { ok: false, error: invErr.message });

  let existing = null;
  try { existing = await findUserByEmail(admin, email); } catch (e) {
    return json(req, 500, { ok: false, error: mailHint(e).message, code: mailHint(e).code });
  }

  // Link a worker who was added before their email was known: attach this
  // email to their existing auth row (same profile id) instead of inviting
  // a second account. Does not send mail by itself.
  if (!existing && targetProfile) {
    try {
      const got = await admin.auth.admin.getUserById(targetProfile.id);
      existing = got.data?.user || null;
    } catch {
      existing = null;
    }
    if (!existing) {
      const created = await admin.auth.admin.createUser({
        id: targetProfile.id,
        email,
        email_confirm: true,
        user_metadata: { full_name: fullName || targetProfile.full_name || "" },
      });
      if (created.error) return json(req, 400, { ok: false, error: created.error.message });
      existing = created.data?.user || null;
    } else if (normalizeEmail(existing.email) !== email) {
      const upd = await admin.auth.admin.updateUserById(targetProfile.id, {
        email,
        email_confirm: true,
        user_metadata: { full_name: fullName || targetProfile.full_name || "" },
      });
      if (upd.error) return json(req, 400, { ok: false, error: upd.error.message });
      existing = upd.data?.user || existing;
    }
    await admin.from("profiles").update({ email, updated_at: new Date().toISOString() }).eq("id", targetProfile.id);
  }

  // One generateLink only. Do not also inviteUserByEmail / signInWithOtp —
  // that mints a second token and can invalidate the email. The link is an
  // in-app click-through page so chat / link previews cannot use the token up.
  let link: string | null = null;
  let mailError: { code: string; message: string } | null = null;

  try {
    const still = existing || await findUserByEmail(admin, email);
    const type = still ? "magiclink" : "invite";
    const { data, error } = await admin.auth.admin.generateLink({
      type,
      email,
      options: {
        data: fullName ? { full_name: fullName } : {},
        redirectTo: redirect,
      },
    });
    if (error) {
      mailError = mailHint(error);
    } else {
      const typ = generateType(data, type);
      const th = hashedToken(data) || tokenFromActionLink(data);
      if (!th) mailError = { code: "invite_failed", message: "Could not create a sign-in link." };
      else link = clickThroughLink(redirect, th, typ, email);
    }
  } catch (e) {
    mailError = mailHint(e);
  }

  if (!link) {
    return json(req, 200, {
      ok: false,
      emailed: false,
      email,
      link: null,
      code: mailError?.code || "invite_failed",
      error: mailError?.message || "Could not send an invite or create a sign-in link.",
    });
  }

  return json(req, 200, {
    ok: true,
    emailed: false,
    email,
    link,
    code: null,
    error: null,
    message: "Copy the sign-in link below and send it to " + email + " yourself. They must tap “Tap to sign in” — a chat preview will not use up the link.",
  });
});
