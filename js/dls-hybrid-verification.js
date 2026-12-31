"use strict";

(function () {
  const db = window.igeeSupabase;
  let matchId = new URLSearchParams(location.search).get("match_id") || new URLSearchParams(location.search).get("id");
  const fileInput = document.getElementById("dlsResultEvidence");
  const preview = document.getElementById("dlsEvidencePreview");
  const submitBtn = document.getElementById("submitDlsResult");
  const changeBtn = document.getElementById("changeDlsEvidence");
  const deadlineBox = document.getElementById("dlsEvidenceDeadline");
  const timerText = document.getElementById("dlsEvidenceTimer");
  const timerNote = document.getElementById("dlsEvidenceTimerNote");
  const ownStatus = document.getElementById("dlsHybridStatus");
  const opponentStatus = document.getElementById("dlsHybridOpponentStatus");
  const teamStatus = document.getElementById("dlsAccountTeamStatus");
  if (!db || !submitBtn || !ownStatus || !fileInput || !preview || !teamStatus) return;

  // Retry OCR on evidence already stored; no second upload is required.
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.id = "retryDlsVerification";
  retryBtn.className = submitBtn.className;
  retryBtn.textContent = "RETRY AI VERIFICATION";
  retryBtn.hidden = true;
  submitBtn.insertAdjacentElement("afterend", retryBtn);

  let userId = null;
  let busy = false;
  let previewUrl = null;
  let myEvidencePath = null;
  let firstSubmittedAt = null;
  let timerInterval = null;
  let opponentHasSubmitted = false;
  const MAX_BYTES = 5 * 1024 * 1024;
  const say = (el, message, error) => {
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("error", Boolean(error));
  };
  const selectedFile = () => fileInput.files && fileInput.files[0];

  fileInput.addEventListener("change", () => {
    const file = selectedFile();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview.removeAttribute("src");
    preview.style.display = "none";
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size <= 0 || file.size > MAX_BYTES) {
      say(ownStatus, "Choose a JPG, PNG or WebP image no larger than 5 MB.", true);
      fileInput.value = "";
      return;
    }
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
    preview.style.display = "block";
  });

  async function refresh() {
    if (!matchId || !userId) return;
    const { data, error } = await db.from("dls_hybrid_result_submissions")
      .select("player_id,ocr_status,ocr_model_version,submitted_at,evidence_bucket,evidence_path")
      .eq("match_id", matchId);
    if (error) throw error;
    const rows = data || [];
    const mine = rows.find(x => x.player_id === userId);
    myEvidencePath = mine?.evidence_path || null;
    const { data: evidenceClock, error: clockError } = await db.from("arena_matches")
      .select("evidence_window_started_at,evidence_deadline_at")
      .eq("id", matchId).maybeSingle();
    if (clockError) throw clockError;
    firstSubmittedAt = evidenceClock?.evidence_window_started_at
      ? Date.parse(evidenceClock.evidence_window_started_at) : null;
    window.__igeeDlsEvidenceDeadline = evidenceClock?.evidence_deadline_at
      ? Date.parse(evidenceClock.evidence_deadline_at) : null;
    if (mine && myEvidencePath) {
      const signed = await db.storage.from(mine.evidence_bucket || "match-evidence").createSignedUrl(myEvidencePath, 300);
      if (!signed.error && signed.data?.signedUrl && !selectedFile()) {
        preview.src = signed.data.signedUrl;
        preview.style.display = "block";
        if (changeBtn) changeBtn.hidden = false;
      }
    } else if (changeBtn) changeBtn.hidden = true;
    updateDeadline();
    const other = rows.find(x => x.player_id !== userId);
    opponentHasSubmitted = Boolean(other);
    const playerIds = [userId, other?.player_id].filter(Boolean);
    const { data: profiles, error: profileError } = await db.from("profiles")
      .select("id,dls_game_name").in("id", playerIds);
    if (profileError) throw profileError;
    const myTeam = (profiles || []).find(x => x.id === userId)?.dls_game_name;
    const opponentTeam = other ? (profiles || []).find(x => x.id === other.player_id)?.dls_game_name : null;
    say(teamStatus, myTeam
      ? "Your saved DLS team name: " + myTeam + ". This is reused automatically for your DLS matches."
      : "Your DLS team name is missing. Open Settings → My In-Game Names and save it before creating or joining a DLS match.", !myTeam);
    if (other && !opponentTeam) {
      say(opponentStatus, "Your opponent has not added a DLS team name in Settings yet. They must add it before score comparison can proceed.", true);
    }
    say(ownStatus, mine
      ? (String(mine.ocr_model_version || "").includes("OCR.space")
        ? "Your screenshot is saved and OCR text extraction has run. IGEE AI will compare both players’ team-anchored scorelines and settle automatically when they agree. OCR cannot conclusively prove that an image was never edited."
        : "Your screenshot is saved. Verification status: " + String(mine.ocr_status || "pending").replace(/_/g, " ").toUpperCase() + ".")
      : "You have not submitted your final DLS screenshot yet.", false);
    say(opponentStatus, other
      ? "Your opponent has submitted a screenshot. Verification status: " + String(other.ocr_status || "pending").replace(/_/g, " ").toUpperCase() + "."
      : "Waiting for your opponent to submit their own final DLS screenshot.", false);
    submitBtn.textContent = mine ? "UPDATE SCREENSHOT" : "SUBMIT RESULT SCREENSHOT";
    retryBtn.hidden = !(mine && !mine.ocr_model_version && mine.ocr_status === "pending");
    if (changeBtn) changeBtn.hidden = !mine;
  }

  async function init() {
    if (!matchId) throw new Error("This match room link is missing its Match ID. Open it from My Matches.");
    const { data, error } = await db.auth.getUser();
    if (error) throw error;
    if (!data.user) throw new Error("Sign in to submit your match result.");
    userId = data.user.id;
    const { data: match, error: matchError } = await db.from("arena_matches")
      .select("id,player_one_id,player_two_id,game_name,match_status,funding_status")
      .eq("id", matchId).maybeSingle();
    if (matchError) throw matchError;
    if (!match || ![match.player_one_id, match.player_two_id].includes(userId)) {
      throw new Error("This signed-in account is not a participant in the selected match.");
    }
    if (!String(match.game_name || "").toLowerCase().includes("dream league soccer")) {
      throw new Error("This screenshot submission flow is currently enabled for DLS matches.");
    }
    const unlocked = match.funding_status === "reserved" &&
      ["in_progress", "awaiting_result", "under_review"].includes(match.match_status);
    fileInput.disabled = !unlocked;
    submitBtn.disabled = !unlocked;
    if (!unlocked) {
      say(ownStatus, "Screenshot submission opens after the funded match has started. Finish the match first.", false);
      say(opponentStatus, "Waiting for the match to start.", false);
      return;
    }
    await refresh();
  }

  if (changeBtn) changeBtn.addEventListener("click", () => fileInput.click());

  function updateDeadline() {
    if (!deadlineBox || !firstSubmittedAt) { if (deadlineBox) deadlineBox.hidden = true; return; }
    deadlineBox.hidden = false;
    const deadline = Number(window.__igeeDlsEvidenceDeadline || (firstSubmittedAt + 120000));
    const remaining = Math.max(0, deadline - Date.now());
    const seconds = Math.ceil(remaining / 1000);
    if (timerText) timerText.textContent = String(Math.floor(seconds / 60)).padStart(2,"0") + ":" + String(seconds % 60).padStart(2,"0");
    if (timerNote) timerNote.textContent = opponentHasSubmitted
      ? "Both screenshots are submitted. AI score comparison is running."
      : remaining > 0
        ? "The other player has until this timer reaches zero to submit their screenshot."
        : "Two-minute submission window ended. The match is flagged for timeout adjudication; payout is withheld unless the submitted evidence passes the required checks.";
  }

  retryBtn.addEventListener("click", async () => {
    if (busy || !myEvidencePath) return;
    busy = true;
    retryBtn.disabled = true;
    retryBtn.textContent = "CHECKING SAVED SCREENSHOT…";
    try {
      say(ownStatus, "Starting verification on your already-uploaded screenshot…", false);
      const verification = await db.functions.invoke("dls-evidence-verifier", { body: { match_id: matchId } });
      if (verification.error) {
        say(ownStatus, "The saved screenshot is still stored, but verification could not finish: " + (verification.error.message || "Please retry."), true);
      } else {
        say(ownStatus, verification.data?.reason || "Saved screenshot checked. Refreshing match status…", false);
      }
      await refresh();
    } catch (error) {
      say(ownStatus, error.message || "Could not retry screenshot verification.", true);
    } finally {
      busy = false;
      retryBtn.disabled = false;
      retryBtn.textContent = "RETRY AI VERIFICATION";
    }
  });

  submitBtn.addEventListener("click", async () => {
    if (busy) return;
    const file = selectedFile();
    if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size <= 0 || file.size > MAX_BYTES) {
      say(ownStatus, "Choose the original full-time screenshot (JPG, PNG or WebP, maximum 5 MB).", true);
      return;
    }
    busy = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "UPLOADING SCREENSHOT…";
    let uploadedPath = null;
    try {
      const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
      const path = matchId + "/" + userId + "/" + Date.now() + "." + ext;
      uploadedPath = path;
      const upload = await db.storage.from("match-evidence").upload(path, file, {
        contentType: file.type, upsert: false, cacheControl: "3600"
      });
      if (upload.error) throw upload.error;
      // The legacy database RPC still has required score columns. These zero values
      // are storage placeholders only; they are not shown as player claims and must
      // never authorize settlement. Trusted OCR score mapping is not implemented yet.
      const result = await db.rpc("submit_dls_hybrid_result", {
        p_match_id: matchId,
        p_player_score: 0,
        p_opponent_score: 0,
        p_evidence_path: path,
        p_evidence_mime_type: file.type,
        p_evidence_size_bytes: file.size
      });
      if (result.error) throw result.error;
      say(ownStatus, "Screenshot uploaded. IGEE AI is reading the final score and checking the opponent submission…", false);
      const verification = await db.functions.invoke("dls-evidence-verifier", { body: { match_id: matchId } });
      if (verification.error) {
        say(ownStatus, "Your screenshot is saved, but automatic score verification could not finish. No payout was made; please try again shortly.", true);
      } else {
        say(ownStatus, verification.data?.reason || "Screenshot checked. " + (verification.data?.automatic_payout ? "Both scorelines agree and the winner’s game balance has been credited automatically." : (verification.data?.reason || "Waiting for the opponent’s screenshot and score comparison.")), false);
      }
      await refresh();
    } catch (error) {
      if (uploadedPath) {
        const cleanup = await db.storage.from("match-evidence").remove([uploadedPath]);
        if (cleanup.error) console.warn("Could not clean up unlinked evidence object:", cleanup.error.message);
      }
      say(ownStatus, error.message || "Could not submit your screenshot. Please try again.", true);
    } finally {
      busy = false;
      submitBtn.disabled = false;
      if (submitBtn.textContent === "UPLOADING SCREENSHOT…") submitBtn.textContent = "SUBMIT RESULT SCREENSHOT";
    }
  });

  window.addEventListener("igee-match-loaded", event => {
    if (event.detail?.matchId && event.detail.matchId !== matchId) {
      matchId = event.detail.matchId;
      init().catch(error => say(ownStatus, error.message || "Could not load result verification.", true));
    }
  });
  init().catch(error => {
    say(ownStatus, error.message || "Could not load result verification.", true);
    say(opponentStatus, "Opponent submission status is unavailable until this match is loaded.", true);
  });
  window.setInterval(() => refresh().catch(error => console.warn("DLS result status refresh failed:", error)), 7000);
  timerInterval = window.setInterval(updateDeadline, 250);
  window.addEventListener("beforeunload", () => { if (previewUrl) URL.revokeObjectURL(previewUrl); if (timerInterval) clearInterval(timerInterval); });
})();
