import { createClient } from "npm:@supabase/supabase-js@2";

// SHA-256 of the randomly generated Uniforms service credential. The raw
// credential is stored only in the Uniforms worker's runtime secrets.
const credentialDigest = "587037b5e57b9f9146306a9280fd901517efe601e30b4381c29c28bbf8b61427";

async function isUniformService(request: Request) {
  const key = request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!key) return false;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  let difference = 0;
  for (let i = 0; i < digest.length; i += 1) {
    difference |= digest[i] ^ parseInt(credentialDigest.slice(i * 2, i * 2 + 2), 16);
  }
  return difference === 0;
}

function decision(allowed: boolean, status = 200) {
  return Response.json({ allowed }, { status, headers: { "Cache-Control": "no-store" } });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return decision(false, 405);
  if (!await isUniformService(request)) return decision(false, 401);

  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) return decision(false, 400);

  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return decision(false, 503);
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.from("profiles")
    .select("id")
    .eq("email", email)
    .eq("role", "admin")
    .eq("active", true)
    .maybeSingle();
  if (error) return decision(false, 503);
  return decision(Boolean(data));
});
