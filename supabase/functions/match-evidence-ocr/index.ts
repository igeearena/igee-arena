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
    const ocrKey = Deno.env.get("OCR_SPACE_API_KEY");
    if (!url || !anon || !service) return respond({ error: "Supabase verification backend is not configured." }, 503);
    if (!ocrKey) return respond({ error: "OCR_SPACE_API_KEY is missing from Edge Function secrets." }, 503);

    const userClient = createClient(url, anon, {
      global: { headers: { Authorization: auth } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await userClient.auth.getUser();
    if (authError || !authData.user) return respond({ error: "Your session is invalid." }, 401);

    const body = await req.json();
    if (!uuid(body?.match_id)) return respond({ error: "A valid match_id is required." }, 400);

    const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: match, error: matchError } = await admin.from("arena_matches")
      .select("id,player_one_id,player_two_id,game_name,match_status,funding_status")
      .eq("id", body.match_id).maybeSingle();
    if (matchError || !match) return respond({ error: "Match not found." }, 404);

    const playerId = authData.user.id;
    if (![match.player_one_id, match.player_two_id].includes(playerId)) return respond({ error: "Not a match participant." }, 403);
    if (match.funding_status !== "reserved" || !["in_progress", "awaiting_result", "under_review"].includes(match.match_status)) {
      return respond({ error: "This match is not eligible for evidence analysis." }, 409);
    }

    let path: string | null = null;
    let declaredMime: string | null = null;
    let declaredSize = 0;

    // Current DLS submission storage.
    const { data: dlsSubmission } = await admin.from("dls_hybrid_result_submissions")
      .select("evidence_path,evidence_mime_type,evidence_size_bytes")
      .eq("match_id", match.id).eq("player_id", playerId).maybeSingle();

    if (dlsSubmission) {
      path = dlsSubmission.evidence_path;
      declaredMime = dlsSubmission.evidence_mime_type;
      declaredSize = Number(dlsSubmission.evidence_size_bytes || 0);
    } else {
      // Shared evidence structure for the other games and future unified UI.
      const { data: genericSubmission } = await admin.from("match_result_submissions")
        .select("id").eq("match_id", match.id).eq("player_id", playerId).maybeSingle();
      if (genericSubmission) {
        const { data: evidence } = await admin.from("match_evidence")
          .select("bucket_id,object_path,mime_type,file_size_bytes")
          .eq("submission_id", genericSubmission.id).eq("uploaded_by", playerId).maybeSingle();
        if (evidence) {
          path = evidence.object_path;
          declaredMime = evidence.mime_type;
          declaredSize = Number(evidence.file_size_bytes || 0);
        }
      }
    }

    if (!path || !declaredMime || !path.startsWith(match.id + "/" + playerId + "/")) {
      return respond({ error: "No screenshot was found for this player and match." }, 404);
    }
    if (!["image/jpeg", "image/png", "image/webp"].includes(declaredMime) || declaredSize < 1 || declaredSize > 5 * 1024 * 1024) {
      return respond({ error: "Evidence must be a JPG, PNG or WebP image no larger than 5 MB." }, 422);
    }

    const { data: file, error: downloadError } = await admin.storage.from("match-evidence").download(path);
    if (downloadError || !file) return respond({ error: "Stored evidence could not be retrieved." }, 422);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length < 1 || bytes.length > 5 * 1024 * 1024) return respond({ error: "Stored image exceeds the 5 MB limit." }, 413);
    const detectedMime = imageKind(bytes);
    if (!detectedMime || detectedMime !== declaredMime) {
      await admin.from("match_evidence_ocr_results").upsert({
        match_id: match.id, player_id: playerId, game_name: match.game_name, evidence_path: path,
        parsed_text: null, provider_is_error: true, verification_status: "needs_review",
        review_reason: "Image file signature does not match its declared MIME type.",
        updated_at: new Date().toISOString(),
      }, { onConflict: "match_id,player_id" });
      await admin.from("dls_hybrid_result_submissions").update({
        ocr_status: "manual_review", ocr_model_version: "file-integrity-check",
        ocr_checked_at: new Date().toISOString(), updated_at: new Date().toISOString()
      }).eq("match_id", match.id).eq("player_id", playerId);
      await admin.from("arena_matches").update({ match_status: "under_review", result_status: "evidence_review" }).eq("id", match.id);
      return respond({ status: "manual_review", reason: "Image file integrity check failed. No payout was authorized." });
    }

    const form = new FormData();
    form.append("file", new Blob([bytes], { type: detectedMime }), "match-evidence." + (detectedMime === "image/png" ? "png" : detectedMime === "image/webp" ? "webp" : "jpg"));
    form.append("language", "eng");
    form.append("isOverlayRequired", "false");
    form.append("detectOrientation", "true");
    form.append("scale", "true");
    form.append("OCREngine", "2");

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    let parsedText = "";
    try {
      const response = await fetch("https://api.ocr.space/parse/image", {
        method: "POST",
        headers: { apikey: ocrKey },
        body: form,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("OCR.space returned HTTP " + response.status);
      const json = await response.json();
      if (json?.IsErroredOnProcessing === true) throw new Error(String(json?.ErrorMessage || "OCR.space could not process the image"));
      parsedText = Array.isArray(json?.ParsedResults)
        ? json.ParsedResults.map((x: any) => String(x?.ParsedText || "")).join("\n").trim()
        : "";
      if (!parsedText) throw new Error("OCR.space returned no readable text.");
    } catch (error) {
      const reason = error instanceof Error ? error.message : "OCR provider error";
      await admin.from("match_evidence_ocr_results").upsert({
        match_id: match.id, player_id: playerId, game_name: match.game_name, evidence_path: path,
        parsed_text: null, provider_is_error: true, verification_status: "provider_error",
        review_reason: reason.slice(0, 500), updated_at: new Date().toISOString(),
      }, { onConflict: "match_id,player_id" });
      await admin.from("dls_hybrid_result_submissions").update({
        ocr_status: "manual_review", ocr_model_version: "OCR.space unavailable",
        ocr_checked_at: new Date().toISOString(), updated_at: new Date().toISOString()
      }).eq("match_id", match.id).eq("player_id", playerId);
      await admin.from("arena_matches").update({ match_status: "under_review", result_status: "evidence_review" }).eq("id", match.id);
      return respond({ status: "manual_review", reason: "OCR could not read this image. No payout was authorized." });
    } finally {
      clearTimeout(timeout);
    }

    // OCR.space extracts text only. It is not an image-forensics or AI-image detector.
    // Keep all six games in the shared evidence pipeline, but never auto-pay from OCR text alone.
    const { error: saveError } = await admin.from("match_evidence_ocr_results").upsert({
      match_id: match.id, player_id: playerId, game_name: match.game_name, evidence_path: path,
      provider: "ocr.space", parsed_text: parsedText.slice(0, 20000), provider_is_error: false,
      verification_status: "needs_review",
      review_reason: "OCR text extracted. Game-specific score parsing and image authenticity checks are not yet approved for automatic settlement.",
      updated_at: new Date().toISOString(),
    }, { onConflict: "match_id,player_id" });
    if (saveError) {
      console.error("Could not save OCR result:", saveError.message);
      return respond({ error: "OCR succeeded but the result could not be saved." }, 500);
    }
    await admin.from("dls_hybrid_result_submissions").update({
      ocr_status: "manual_review", ocr_extracted_text: parsedText.slice(0, 12000),
      ocr_model_version: "OCR.space Engine 2 (text extraction only)",
      ocr_checked_at: new Date().toISOString(), updated_at: new Date().toISOString()
    }).eq("match_id", match.id).eq("player_id", playerId);
    await admin.from("arena_matches").update({ match_status: "under_review", result_status: "evidence_review" }).eq("id", match.id);

    return respond({
      status: "ocr_complete_needs_review",
      game: match.game_name,
      extracted_text: parsedText.slice(0, 4000),
      automatic_payout: false,
      next_step: "Compare both players' evidence and complete game-specific score and authenticity checks before settlement.",
    });
  } catch (error) {
    console.error("Shared match evidence OCR failed:", error);
    return respond({ error: "Evidence OCR request failed." }, 500);
  }
});
