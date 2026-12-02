// Admin-only: permanently delete an employee's login and profile.
// Historical records are kept (FK ON DELETE SET NULL + stored names).
// The service role key stays on the server; the browser never sees it.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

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

function norm(v: unknown) {
  return String(v || "").trim().toLowerCase();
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
  const { data: actor, error: profErr } = await admin
    .from("profiles")
    .select("id, role, active, deleted")
    .eq("id", userData.user.id)
    .maybeSingle();
  if (profErr) return json(req, 500, { ok: false, error: "Could not check admin permission." });
  if (!actor || actor.role !== "admin" || !actor.active || actor.deleted) {
    return json(req, 403, { ok: false, error: "Admins only." });
  }

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { body = {}; }

  const email = norm(body.email);
  const targetId = String(body.id || "").trim();

  // Pending invite only (no profile id): remove the pre-approval row.
  if (!targetId) {
    if (!email || !email.includes("@")) return json(req, 400, { ok: false, error: "A valid email is required." });
    const { error } = await admin.from("invites").delete().eq("email", email);
    if (error) return json(req, 400, { ok: false, error: error.message });
    return json(req, 200, { ok: true, invited: true, email });
  }

  if (targetId === userData.user.id) {
    return json(req, 400, { ok: false, error: "You cannot delete your own account." });
  }

  const { data: target, error: tErr } = await admin
    .from("profiles")
    .select("id, email, full_name, role, active, deleted")
    .eq("id", targetId)
    .maybeSingle();
  if (tErr) return json(req, 500, { ok: false, error: "Could not load that employee." });
  if (!target) return json(req, 404, { ok: false, error: "That employee was not found." });

  const confirm = norm(body.confirm_name);
  if (confirm) {
    const names = [target.full_name, target.email].map(norm).filter(Boolean);
    if (names.indexOf(confirm) < 0) {
      return json(req, 400, { ok: false, error: "Type their name exactly to confirm the delete." });
    }
  }

  if (target.role === "admin") {
    const { data: others, error: oErr } = await admin
      .from("profiles")
      .select("id")
      .eq("role", "admin")
      .eq("active", true)
      .eq("deleted", false)
      .neq("id", targetId);
    if (oErr) return json(req, 500, { ok: false, error: "Could not check remaining admins." });
    if (!others || others.length === 0) {
      return json(req, 400, { ok: false, error: "You cannot remove the last active admin." });
    }
  }

  const targetEmail = norm(target.email);
  if (targetEmail) {
    await admin.from("invites").delete().eq("email", targetEmail);
  }

  // Deleting the auth user cascades to the profile row; the BEFORE DELETE
  // trigger snapshots names onto historical records first.
  const { error: delErr } = await admin.auth.admin.deleteUser(targetId);
  if (delErr) {
    // Profile may remain if Auth delete failed; try profile-only as a last resort
    // only after reporting the Auth error.
    return json(req, 400, { ok: false, error: delErr.message || "Could not delete the login." });
  }

  return json(req, 200, {
    ok: true,
    id: targetId,
    email: target.email,
    name: target.full_name || target.email,
  });
});
