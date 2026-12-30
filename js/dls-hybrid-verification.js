"use strict";

(function () {
  const db = window.igeeSupabase;
  let matchId = new URLSearchParams(location.search).get("match_id") || new URLSearchParams(location.search).get("id");
  const scoreMe = document.getElementById("dlsMyScore");
  const scoreOpponent = document.getElementById("dlsOpponentScore");
  const fileInput = document.getElementById("dlsResultEvidence");
  const preview = document.getElementById("dlsEvidencePreview");
  const submitBtn = document.getElementById("submitDlsResult");
  const ownStatus = document.getElementById("dlsHybridStatus");
  const opponentStatus = document.getElementById("dlsHybridOpponentStatus");
  const confirmBtn = document.getElementById("confirmDlsVerifiedResult");
  const verifyBtn = document.createElement("button");
  verifyBtn.type = "button";
  verifyBtn.className = submitBtn ? submitBtn.className : "btn";
  verifyBtn.textContent = "RECHECK MY SCREENSHOT";
  verifyBtn.disabled = true;
  verifyBtn.style.marginLeft = "8px";
  if (submitBtn && submitBtn.parentNode) submitBtn.insertAdjacentElement("afterend", verifyBtn);
  if (!db || !submitBtn || !ownStatus) return;

  let userId = null;
  let busy = false;
  let previewUrl = null;
  const MAX_BYTES = 5 * 1024 * 1024;
  const say = (el, message, error) => {
    el.textContent = message;
    el.classList.toggle("error", Boolean(error));
  };

  function selectedFile() {
    return fileInput.files && fileInput.files[0];
  }

  fileInput.addEventListener("change", () => {
    const file = selectedFile();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview.removeAttribute("src");
    preview.style.display = "none";
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > MAX_BYTES) {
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
      .select("player_id,player_score,opponent_score,ocr_status,ocr_confidence,ocr_player_one_score,ocr_player_two_score,ocr_model_version,ocr_extracted_text,submitted_at")
      .eq("match_id", matchId);
    if (error) throw error;
    const rows = data || [];
    const mine = rows.find(x => x.player_id === userId);
    const other = rows.find(x => x.player_id !== userId);
    say(ownStatus, mine
      ? (mine.ocr_status === "verified"
        ? "Your screenshot passed the trusted verification stage. Score: " + mine.player_score + "–" + mine.opponent_score + ". Waiting for the remaining match checks."
        : (String(mine.ocr_model_version || "").includes("OCR.space")
          ? "OCR is connected and has extracted text from your screenshot. Screenshot authenticity and final-score matching still need verification, so this submission remains in administrator review. No payout has been made."
          : "Your screenshot is saved. Verification status: " + String(mine.ocr_status || "pending").replace(/_/g, " ").toUpperCase() + ". Further verification is required before any payout."))
      : "You have not submitted your result yet.", false);
    say(opponentStatus, other
      ? "Opponent submitted a result. Claimed score from their side: " + other.player_score + "–" + other.opponent_score + ". Verification: " + String(other.ocr_status || "pending").replace(/_/g, " ").toUpperCase() + (String(other.ocr_model_version || "").includes("OCR.space") ? " (text extracted; authenticity and score matching still need review)." : ".")
      : "Waiting for your opponent to submit their score and screenshot.", false);
    const independentlyVerified = rows.length === 2 && rows.every(x => x.ocr_status === "verified" && Number(x.ocr_confidence) >= 0.95) &&
      rows[0].ocr_player_one_score === rows[1].ocr_player_one_score &&
      rows[0].ocr_player_two_score === rows[1].ocr_player_two_score &&
      rows[0].ocr_player_one_score !== rows[0].ocr_player_two_score;
    if (confirmBtn) {
      confirmBtn.disabled = !independentlyVerified || busy;
      confirmBtn.textContent = independentlyVerified ? "CONFIRM VERIFIED FINAL SCORE" : "WAITING FOR BOTH VERIFIED SCREENSHOTS";
    }
    if (mine) {
      scoreMe.value = String(mine.player_score);
      scoreOpponent.value = String(mine.opponent_score);
      submitBtn.textContent = "UPDATE MY RESULT SUBMISSION";
    }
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
      throw new Error("This hybrid screenshot flow is currently enabled for DLS matches.");
    }
    const resultIsUnlocked = match.funding_status === "reserved" &&
      ["in_progress", "awaiting_result", "under_review"].includes(match.match_status);
    verifyBtn.disabled = true;
    [scoreMe, scoreOpponent, fileInput, submitBtn].forEach(control => {
      if (control) control.disabled = !resultIsUnlocked;
    });
    if (confirmBtn) confirmBtn.disabled = true;
    if (!resultIsUnlocked) {
      say(ownStatus, "Result submission is locked. It opens for both players only after the funded match has started. Finish the match countdown and play first.", false);
      say(opponentStatus, "Waiting for the match to start. Screenshot evidence cannot be submitted before gameplay begins.", false);
      return;
    }
    await refresh();
    verifyBtn.disabled = false;
  }

  verifyBtn.addEventListener("click", async () => {
    if (busy || verifyBtn.disabled || !matchId) return;
    busy = true;
    verifyBtn.disabled = true;
    verifyBtn.textContent = "CHECKING SCREENSHOT…";
    try {
      const { data, error } = await db.functions.invoke("dls-evidence-verifier", {
        body: { match_id: matchId }
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      say(ownStatus, data?.status === "verified"
        ? "Trusted screenshot verification passed. Waiting for both verified results and player confirmations."
        : (data?.reason || "The evidence was checked but is not cleared for automatic payout."), false);
      await refresh();
    } catch (error) {
      say(ownStatus, error.message || "Could not recheck the submitted evidence.", true);
    } finally {
      busy = false;
      verifyBtn.disabled = false;
      verifyBtn.textContent = "RECHECK MY SCREENSHOT";
    }
  });

  if (confirmBtn) confirmBtn.addEventListener("click", async () => {
    if (busy || confirmBtn.disabled) return;
    busy = true; confirmBtn.disabled = true; confirmBtn.textContent = "CONFIRMING & CHECKING SETTLEMENT…";
    try {
      const result = await db.functions.invoke("dls-confirm-settlement", { body: { match_id: matchId } });
      if (result.error) throw result.error;
      const data = result.data || {};
      if (data.status === "settled") {
        say(ownStatus, "Verified match settled. Winner payout: " + Number(data.settlement?.payout || 0).toLocaleString() + " NGN. Platform fee: " + Number(data.settlement?.fee || 0).toLocaleString() + " NGN.", false);
      } else {
        say(ownStatus, data.message || "Your confirmation is saved. Waiting for the opponent to confirm.", false);
      }
      await refresh();
    } catch (error) {
      say(ownStatus, error.message || "Could not confirm the verified result.", true);
    } finally { busy = false; await refresh().catch(() => {}); }
  });

  submitBtn.addEventListener("click", async () => {
    if (busy) return;
    const file = selectedFile();
    const my = Number(scoreMe.value);
    const opp = Number(scoreOpponent.value);
    if (!Number.isInteger(my) || !Number.isInteger(opp) || my < 0 || opp < 0 || my > 99 || opp > 99) {
      say(ownStatus, "Enter both final scores as whole numbers from 0 to 99.", true);
      return;
    }
    if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size <= 0 || file.size > MAX_BYTES) {
      say(ownStatus, "Choose the original full-time screenshot (JPG, PNG or WebP, maximum 5 MB).", true);
      return;
    }
    busy = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "UPLOADING SECURE EVIDENCE…";
    let uploadedPath = null;
    try {
      const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
      const path = matchId + "/" + userId + "/" + Date.now() + "." + ext;
      uploadedPath = path;
      const upload = await db.storage.from("match-evidence").upload(path, file, {
        contentType: file.type, upsert: false, cacheControl: "3600"
      });
      if (upload.error) throw upload.error;
      const result = await db.rpc("submit_dls_hybrid_result", {
        p_match_id: matchId,
        p_player_score: my,
        p_opponent_score: opp,
        p_evidence_path: path,
        p_evidence_mime_type: file.type,
        p_evidence_size_bytes: file.size
      });
      if (result.error) throw result.error;
      say(ownStatus, "Evidence uploaded. Running secure file and result checks…", false);
      const verification = await db.functions.invoke("dls-evidence-verifier", {
        body: { match_id: matchId }
      });
      if (verification.error) {
        say(ownStatus, "Your screenshot is safely submitted, but automatic analysis could not run. The match must go to administrator review; no payout was made.", true);
      } else if (verification.data?.status === "verified") {
        say(ownStatus, "Your screenshot passed the first trusted OCR check. Both players still need matching verified evidence and result confirmation before settlement.", false);
      } else {
        say(ownStatus, "Your screenshot is safely submitted and flagged for administrator review. " +
          (verification.data?.reason || "Trusted image analysis is not configured yet.") +
          " No automatic payout was made.", false);
      }
      submitBtn.textContent = "UPDATE MY RESULT SUBMISSION";
      await refresh();
    } catch (error) {
      if (uploadedPath) {
        const cleanup = await db.storage.from("match-evidence").remove([uploadedPath]);
        if (cleanup.error) console.warn("Could not clean up unlinked evidence object:", cleanup.error.message);
      }
      say(ownStatus, error.message || "Could not submit your result. Please try again.", true);
    } finally {
      busy = false;
      submitBtn.disabled = false;
      if (submitBtn.textContent === "UPLOADING SECURE EVIDENCE…") submitBtn.textContent = "SUBMIT SCORE & SCREENSHOT";
    }
  });

  window.addEventListener("igee-match-loaded", event => {
    if (event.detail && event.detail.matchId && event.detail.matchId !== matchId) {
      matchId = event.detail.matchId;
      init().catch(error => {
        say(ownStatus, error.message || "Could not load result verification.", true);
        say(opponentStatus, "Opponent submission status is unavailable until this match is loaded.", true);
      });
    }
  });

  init().catch(error => {
    say(ownStatus, error.message || "Could not load result verification.", true);
    say(opponentStatus, "Opponent submission status is unavailable until this match is loaded.", true);
  });
  window.setInterval(() => refresh().catch(error => console.warn("DLS result status refresh failed:", error)), 7000);
  window.addEventListener("beforeunload", () => { if (previewUrl) URL.revokeObjectURL(previewUrl); });
})();
