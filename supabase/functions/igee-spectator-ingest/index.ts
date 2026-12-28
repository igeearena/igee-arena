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

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);

  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) return reply({ error: "Sign-in is required." }, 401);

  const contentLength = Number(req.headers.get("content-length") || "0");
  if (contentLength > 65536) return reply({ error: "Request body is too large." }, 413);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const publicKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    const serviceKey = secretKeys.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !publicKey || !serviceKey) return reply({ error: "Backend is not configured." }, 503);

    const userClient = createClient(url, publicKey, {
      global: { headers: { Authorization: authorization } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: authError } = await userClient.auth.getUser();
    if (authError || !userData.user) return reply({ error: "Your sign-in session is invalid or expired." }, 401);

    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return reply({ error: "A JSON object is required." }, 400);
    }
    if (!isUuid(body.session_id)) return reply({ error: "A valid session_id is required." }, 400);

    const admin = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: session, error: sessionError } = await admin
      .from("spectator_sessions")
      .select("id,match_id,player_id,session_status")
      .eq("id", body.session_id)
      .maybeSingle();

    if (sessionError) {
      console.error("Spectator session lookup failed:", sessionError.message);
      return reply({ error: "Unable to load spectator session." }, 500);
    }
    if (!session) return reply({ error: "Spectator session not found." }, 404);
    if (session.player_id !== userData.user.id) return reply({ error: "This capture session belongs to another player." }, 403);
    if (!["created", "active"].includes(session.session_status)) {
      return reply({ error: "Spectator session is not active." }, 409);
    }

    const { data: match, error: matchError } = await admin
      .from("arena_matches")
      .select("id,player_one_id,player_two_id,match_status,spectator_status")
      .eq("id", session.match_id)
      .maybeSingle();

    if (matchError || !match) return reply({ error: "Related match not found." }, 404);
    if (userData.user.id !== match.player_one_id && userData.user.id !== match.player_two_id) {
      return reply({ error: "You are not a participant in this match." }, 403);
    }
    if (!["in_progress", "scheduled"].includes(match.match_status)) {
      return reply({ error: "Match is not accepting spectator events." }, 409);
    }

    const eventType = body.event_type;
    const now = new Date().toISOString();

    if (eventType === "heartbeat" || eventType === "session_started") {
      const { error } = await admin.from("spectator_sessions").update({
        session_status: "active",
        started_at: now,
        last_heartbeat_at: now,
      }).eq("id", session.id);
      if (error) {
        console.error("Spectator heartbeat update failed:", error.message);
        return reply({ error: "Unable to update spectator heartbeat." }, 500);
      }
      await admin.from("arena_matches").update({
        spectator_status: "capturing",
      }).eq("id", match.id).neq("spectator_status", "review_required");
      return reply({ ok: true, event_type: eventType, session_id: session.id });
    }

    if (eventType === "capture_stopped") {
      await admin.from("spectator_sessions").update({ last_heartbeat_at: now }).eq("id", session.id);
      return reply({ ok: true, event_type: eventType, session_id: session.id, awaiting_recording_upload: true });
    }

    if (eventType === "score_reading") {
      const eventId = body.provider_event_id;
      const one = body.score_player_one;
      const two = body.score_player_two;
      const confidence = body.confidence;
      if (typeof eventId !== "string" || eventId.length < 8 || eventId.length > 160) {
        return reply({ error: "A stable provider_event_id is required." }, 400);
      }
      if (!Number.isInteger(one) || one < 0 || one > 100000 ||
          !Number.isInteger(two) || two < 0 || two > 100000) {
        return reply({ error: "Invalid score values." }, 400);
      }
      if (typeof confidence !== "number" || confidence < 0 || confidence > 1) {
        return reply({ error: "Confidence must be between 0 and 1." }, 400);
      }
      const details = body.detection_details ?? {};
      if (!details || typeof details !== "object" || Array.isArray(details)) {
        return reply({ error: "detection_details must be a JSON object." }, 400);
      }
      // DLS final-score readings arrive as LEFT/RIGHT values from device OCR.
      // Resolve those positions against each participant's saved side on the server.
      const isFinalScreen = body.is_final_screen === true;
      const left = body.observed_left_score;
      const right = body.observed_right_score;
      if (!isFinalScreen || !Number.isInteger(left) || left < 0 || left > 100000 ||
          !Number.isInteger(right) || right < 0 || right > 100000) {
        return reply({ error: "A DLS final-screen reading with observed LEFT and RIGHT scores is required." }, 400);
      }
      const { data: sideRows, error: sideError } = await admin
        .from("spectator_match_consents")
        .select("player_id,chosen_side,consented")
        .eq("arena_match_id", match.id)
        .in("player_id", [match.player_one_id, match.player_two_id]);
      if (sideError) return reply({ error: "Unable to verify saved player sides." }, 500);
      const p1Side = sideRows?.find((row: { player_id: string }) => row.player_id === match.player_one_id);
      const p2Side = sideRows?.find((row: { player_id: string }) => row.player_id === match.player_two_id);
      if (!p1Side?.consented || !p2Side?.consented ||
          !["LEFT", "RIGHT"].includes(p1Side.chosen_side) ||
          !["LEFT", "RIGHT"].includes(p2Side.chosen_side) ||
          p1Side.chosen_side === p2Side.chosen_side) {
        return reply({ error: "Both players must have consented and saved opposite DLS sides." }, 409);
      }
      const scoreOne = p1Side.chosen_side === "LEFT" ? left : right;
      const scoreTwo = p2Side.chosen_side === "LEFT" ? left : right;

      const { data: existing } = await admin.from("spectator_score_readings")
        .select("id").eq("session_id", session.id).eq("provider_event_id", eventId).maybeSingle();
      if (existing) return reply({ ok: true, duplicate: true, reading_id: existing.id });

      const { data: reading, error } = await admin.from("spectator_score_readings")
        .insert({
          session_id: session.id,
          score_player_one: scoreOne,
          score_player_two: scoreTwo,
          observed_left_score: left,
          observed_right_score: right,
          is_final_screen: true,
          mapping_status: "mapped",
          confidence,
          detection_details: { ...details, server_player_one_side: p1Side.chosen_side, server_player_two_side: p2Side.chosen_side },
          provider_event_id: eventId,
          source_frame_hash: typeof body.source_frame_hash === "string" ? body.source_frame_hash.slice(0, 128) : null,
          frame_timestamp_ms: Number.isSafeInteger(body.frame_timestamp_ms) && body.frame_timestamp_ms >= 0 ? body.frame_timestamp_ms : null,
        }).select("id").single();

      if (error) {
        if (error.code === "23505") return reply({ ok: true, duplicate: true });
        console.error("Score reading insert failed:", error.message);
        return reply({ error: "Unable to save score reading." }, 500);
      }
      await admin.from("spectator_sessions").update({ last_heartbeat_at: now }).eq("id", session.id);
      return reply({ ok: true, reading_id: reading.id, authoritative: false });
    }

    if (eventType === "recording_uploaded") {
      const expectedPath = `${session.id}/${userData.user.id}/recording.mp4`;
      if (body.object_path !== expectedPath) return reply({ error: "Recording path does not match this session." }, 403);
      const { data: files, error: listError } = await admin.storage
        .from("spectator-recordings")
        .list(`${session.id}/${userData.user.id}`, { search: "recording.mp4" });
      if (listError) {
        console.error("Recording object check failed:", listError.message);
        return reply({ error: "Unable to verify uploaded recording." }, 500);
      }
      const uploaded = (files || []).find((file: { name?: string }) => file.name === "recording.mp4");
      if (!uploaded) return reply({ error: "Recording upload was not found." }, 404);
      const size = Number((uploaded as { metadata?: { size?: number } }).metadata?.size || 0);
      if (!Number.isSafeInteger(size) || size <= 0 || size > 262144000) {
        return reply({ error: "Recording size is invalid or exceeds 250 MB." }, 413);
      }
      const { data: evidence, error: evidenceError } = await admin.from("spectator_evidence")
        .upsert({
          session_id: session.id,
          player_id: userData.user.id,
          bucket_id: "spectator-recordings",
          object_path: expectedPath,
          mime_type: "video/mp4",
          file_size_bytes: size,
          evidence_type: "screen_recording",
          expires_at: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
        }, { onConflict: "bucket_id,object_path" })
        .select("id,object_path,file_size_bytes")
        .single();
      if (evidenceError) {
        console.error("Recording evidence metadata insert failed:", evidenceError.message);
        return reply({ error: "Recording uploaded but evidence registration failed." }, 500);
      }
      const { error: completeError } = await admin.from("spectator_sessions")
        .update({ session_status: "completed", ended_at: now, last_heartbeat_at: now })
        .eq("id", session.id);
      if (completeError) {
        console.error("Spectator session completion failed:", completeError.message);
        return reply({ error: "Recording is stored but the capture session could not be finalized." }, 500);
      }
      const { data: paired } = await admin.from("spectator_sessions")
        .select("id").eq("match_id", match.id).eq("session_status", "completed");
      let verification = "collecting";
      if ((paired || []).length >= 2) {
        const { data: verified, error: verifyError } = await admin.rpc("verify_spectator_match", { p_match_id: match.id });
        if (verifyError) {
          console.error("Trusted spectator verification failed:", verifyError.message);
          verification = "review_or_retry";
        } else {
          verification = verified === true ? "verified_and_settlement_attempted" : "collecting_or_review";
        }
      }
      return reply({ ok: true, evidence_id: evidence.id, file_size_bytes: evidence.file_size_bytes,
        expires_in_hours: 48, session_completed: true, verification });
    }

    if (eventType === "verification") {
      return reply({ error: "Mobile clients cannot submit authoritative winners. AI verification must run in the trusted backend." }, 403);
    }

    return reply({ error: "Unsupported event_type." }, 400);
  } catch (error) {
    console.error("Spectator ingestion error:", error);
    return reply({ error: "Invalid request or internal spectator error." }, 400);
  }
});
