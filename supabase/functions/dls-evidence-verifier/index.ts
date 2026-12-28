import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const respond = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const uuid = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);

function imageKind(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 12 && new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" &&
      new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return respond({ error: "POST required." }, 405);

  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return respond({ error: "Sign in first." }, 401);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anon = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anon || !service) return respond({ error: "Verification backend is not configured." }, 503);

    const userClient = createClient(url, anon, {
      global: { headers: { Authorization: auth } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await userClient.auth.getUser();
    if (authError || !authData.user) return respond({ error: "Your session is invalid." }, 401);

    const body = await req.json();
    if (!body || !uuid(body.match_id)) return respond({ error: "A valid match_id is required." }, 400);

    const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: match, error: matchError } = await admin.from("arena_matches")
      .select("id,player_one_id,player_two_id,game_name,match_status,funding_status")
      .eq("id", body.match_id).maybeSingle();
    if (matchError || !match) return respond({ error: "Match not found." }, 404);
    const playerId = authData.user.id;
    if (![match.player_one_id, match.player_two_id].includes(playerId)) return respond({ error: "Not a match participant." }, 403);
    if (!String(match.game_name || "").toLowerCase().includes("dream league soccer")) return respond({ error: "DLS matches only." }, 400);
    if (match.funding_status !== "reserved" || !["in_progress", "awaiting_result", "under_review"].includes(match.match_status)) {
      return respond({ error: "This match is not eligible for result verification." }, 409);
    }

    const { data: submission, error: subError } = await admin.from("dls_hybrid_result_submissions")
      .select("id,player_id,evidence_bucket,evidence_path,evidence_mime_type,evidence_size_bytes,player_score,opponent_score")
      .eq("match_id", match.id).eq("player_id", playerId).maybeSingle();
    if (subError || !submission) return respond({ error: "Submit your score and screenshot first." }, 404);
    if (submission.evidence_bucket !== "match-evidence" || submission.evidence_size_bytes <= 0 ||
        submission.evidence_size_bytes > 5 * 1024 * 1024 ||
        !submission.evidence_path.startsWith(match.id + "/" + playerId + "/")) {
      return respond({ error: "Evidence metadata failed validation." }, 422);
    }

    const { data: file, error: downloadError } = await admin.storage.from("match-evidence").download(submission.evidence_path);
    if (downloadError || !file) return respond({ error: "Stored evidence could not be retrieved." }, 422);
    if (file.size <= 0 || file.size > 5 * 1024 * 1024) return respond({ error: "Stored image exceeds the 5 MB limit." }, 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const detectedType = imageKind(bytes);
    if (!detectedType || detectedType !== submission.evidence_mime_type) {
      const { error } = await admin.rpc("record_dls_hybrid_ocr_result", {
        p_match_id: match.id, p_player_id: playerId, p_score_player_one: 0, p_score_player_two: 0,
        p_confidence: 0, p_game_detected: false, p_final_screen_detected: false,
        p_model_version: "server-file-integrity-check-v1",
      });
      if (error) console.error("Failed to flag invalid image:", error.message);
      return respond({ status: "manual_review", reason: "Image content does not match its declared file type." }, 200);
    }

    const ocrEndpoint = Deno.env.get("DLS_OCR_ENDPOINT");
    const ocrKey = Deno.env.get("DLS_OCR_API_KEY");
    if (!ocrEndpoint || !ocrKey) {
      const { error } = await admin.rpc("record_dls_hybrid_ocr_result", {
        p_match_id: match.id, p_player_id: playerId, p_score_player_one: 0, p_score_player_two: 0,
        p_confidence: 0, p_game_detected: false, p_final_screen_detected: false,
        p_model_version: "awaiting-trusted-ocr-provider",
      });
      if (error) {
        console.error("Could not place evidence into review:", error.message);
        return respond({ error: "Evidence was stored, but the review status could not be updated." }, 500);
      }
      return respond({
        status: "manual_review",
        reason: "The screenshot passed file-integrity checks. Trusted OCR and image-manipulation analysis are not configured yet.",
        automatic_payout: false,
      });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    let analysis: Record<string, unknown>;
    try {
      let binary = "";
      const chunkSize = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
      }
      const imageBase64 = btoa(binary);
      const response = await fetch(ocrEndpoint, {
        method: "POST",
        headers: { "Authorization": "Bearer " + ocrKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          task: "dls_final_score_and_image_integrity",
          image_base64: imageBase64,
          mime_type: detectedType,
          viewer_is_player_one: playerId === match.player_one_id,\n          claimed_player_score: submission.player_score,
          claimed_opponent_score: submission.opponent_score,
          required_output: {
            score_player_one: "integer 0..99",
            score_player_two: "integer 0..99",
            confidence: "number 0..1",
            game_detected: "boolean",
            final_screen_detected: "boolean",
            manipulation_suspected: "boolean",
            explanation: "short string",
          },
        }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("OCR provider returned HTTP " + response.status);
      const json = await response.json();
      analysis = json && typeof json.result === "object" ? json.result : json;
    } catch (error) {
      console.error("DLS OCR provider failure:", error);
      const { error: markError } = await admin.rpc("record_dls_hybrid_ocr_result", {
        p_match_id: match.id, p_player_id: playerId, p_score_player_one: 0, p_score_player_two: 0,
        p_confidence: 0, p_game_detected: false, p_final_screen_detected: false,
        p_model_version: "ocr-provider-error-manual-review",
      });
      if (markError) console.error("Could not mark provider failure for review:", markError.message);
      return respond({ status: "manual_review", reason: "Image analysis was unavailable; no payout was authorized." });
    } finally {
      clearTimeout(timeout);
    }

    const score1 = analysis.score_player_one;
    const score2 = analysis.score_player_two;
    const confidence = analysis.confidence;
    const gameDetected = analysis.game_detected === true;
    const finalDetected = analysis.final_screen_detected === true;
    const manipulated = analysis.manipulation_suspected === true;
    const valid = Number.isInteger(score1) && score1 >= 0 && score1 <= 99 &&
      Number.isInteger(score2) && score2 >= 0 && score2 <= 99 &&
      typeof confidence === "number" && confidence >= 0 && confidence <= 1;

    if (!valid || manipulated) {
      const { error } = await admin.rpc("record_dls_hybrid_ocr_result", {
        p_match_id: match.id, p_player_id: playerId, p_score_player_one: 0, p_score_player_two: 0,
        p_confidence: 0, p_game_detected: false, p_final_screen_detected: false,
        p_model_version: "ocr-integrity-review-v1",
      });
      if (error) console.error("Manual review status update failed:", error.message);
      return respond({ status: "manual_review", reason: manipulated ? "Possible image manipulation detected." : "OCR output was incomplete or invalid." });
    }

    const { data: result, error: recordError } = await admin.rpc("record_dls_hybrid_ocr_result", {
      p_match_id: match.id,
      p_player_id: playerId,
      p_score_player_one: score1,
      p_score_player_two: score2,
      p_confidence: confidence,
      p_game_detected: gameDetected,
      p_final_screen_detected: finalDetected,
      p_model_version: String(analysis.model_version || "configured-ocr-provider-v1").slice(0, 100),
    });
    if (recordError) {
      console.error("OCR result recording failed:", recordError.message);
      return respond({ error: "OCR completed but trusted result recording failed." }, 500);
    }
    return respond({
      status: result,
      score_player_one: result === "verified" ? score1 : null,
      score_player_two: result === "verified" ? score2 : null,
      automatic_payout: false,
      next_step: "Both players must submit matching verified evidence and confirm the result before settlement.",
    });
  } catch (error) {
    console.error("DLS evidence verification request failed:", error);
    return respond({ error: "Invalid request or verification service error." }, 400);
  }
});
