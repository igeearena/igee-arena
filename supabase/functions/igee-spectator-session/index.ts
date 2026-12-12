import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);

  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) return reply({ error: "Sign-in is required." }, 401);

  try {
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return reply({ error: "A JSON object is required." }, 400);
    }
    const matchId = body.match_id;
    const platform = body.platform;
    if (typeof matchId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(matchId)) {
      return reply({ error: "A valid match_id is required." }, 400);
    }
    if (!["android", "ios", "ipados", "windows", "macos", "web"].includes(platform)) {
      return reply({ error: "Unsupported capture platform." }, 400);
    }

    const url = Deno.env.get("SUPABASE_URL");
    const publicKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
    if (!url || !publicKey) return reply({ error: "Session service is not configured." }, 503);

    const userClient = createClient(url, publicKey, {
      global: { headers: { Authorization: authorization } },
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: userData, error: authError } = await userClient.auth.getUser();
    if (authError || !userData.user) return reply({ error: "Your sign-in session is invalid or expired." }, 401);

    const { data, error } = await userClient.rpc("create_spectator_session", {
      p_match_id: matchId,
      p_platform: platform,
    });
    if (error) {
      console.warn("Spectator session RPC rejected:", error.message);
      return reply({ error: error.message }, 409);
    }

    const session = Array.isArray(data) ? data[0] : data;
    if (!session?.session_id) return reply({ error: "The backend did not return a capture session." }, 500);

    return reply({
      ok: true,
      match_id: matchId,
      session_id: session.session_id,
      session_status: session.session_status,
      player_id: userData.user.id,
      message: "Capture session created. The device must now obtain OS screen-capture permission.",
    });
  } catch (error) {
    console.error("Spectator session bootstrap failed:", error);
    return reply({ error: "Invalid request or internal session error." }, 400);
  }
});
