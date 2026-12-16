"use strict";

(function () {
  const client = window.igeeSupabase;
  const params = new URLSearchParams(window.location.search);
  const matchId = params.get("match_id") || params.get("id");
  const codeEl = document.getElementById("dlsRoomCode");
  const codeWrap = document.getElementById("dlsRoomCodeWrap");
  const copyBtn = document.getElementById("copyDlsRoomCode");
  const readyBtn = document.getElementById("dlsReadyButton");
  const notifyBtn = document.getElementById("notifyOpponentButton");
  const statusEl = document.getElementById("dlsCoordinationStatus");
  const readinessEl = document.getElementById("dlsReadiness");
  const detailsEl = document.getElementById("dlsMatchDetails");
  const consentPanel = document.getElementById("spectatorConsent");
  if (!client || !readyBtn || !statusEl) return;

  let currentUserId = null;
  let currentMatch = null;
  let busy = false;
  let refreshTimer = null;
  let hasScrolledToConsent = false;

  function message(text, isError) {
    statusEl.textContent = text;
    statusEl.classList.toggle("error", Boolean(isError));
  }

  function isDls(gameName) {
    const value = String(gameName || "").toLowerCase();
    return value === "dls" || value.includes("dream league soccer");
  }

  function render() {
    if (!currentMatch) return;
    const match = currentMatch;
    const isPlayerOne = currentUserId === match.player_one_id;
    const myReady = isPlayerOne ? match.player_one_ready : match.player_two_ready;
    const opponentReady = isPlayerOne ? match.player_two_ready : match.player_one_ready;
    const allReady = Boolean(match.player_one_ready && match.player_two_ready);
    const fundingReady = match.funding_status === "reserved";
    window.dispatchEvent(new CustomEvent("igee-dls-readiness", {
      detail: { allReady: allReady }
    }));

    if (detailsEl) {
      detailsEl.textContent =
        match.game_name + " · " + match.currency + " " +
        Number(match.stake_amount).toLocaleString();
    }

    if (codeEl) codeEl.textContent = fundingReady ? (match.dls_room_code || "Preparing code…") : "ROOM CODE LOCKED";
    if (codeWrap) codeWrap.hidden = !isDls(match.game_name) || !fundingReady || !match.dls_room_code;
    if (copyBtn) copyBtn.disabled = !fundingReady || !match.dls_room_code;

    if (readinessEl) {
      readinessEl.textContent =
        "You: " + (myReady ? "READY" : "NOT READY") +
        " · Opponent: " + (opponentReady ? "READY" : "NOT READY");
    }

    readyBtn.disabled = busy || myReady || match.match_status !== "scheduled" || !fundingReady;
    readyBtn.textContent = myReady ? "YOU ARE READY" : "I'M READY";

    if (notifyBtn) {
      notifyBtn.hidden = opponentReady || match.match_status !== "scheduled" || !fundingReady;
      notifyBtn.disabled = busy || !myReady;
      notifyBtn.textContent = myReady
        ? "🔔 NOTIFY OPPONENT — GET READY"
        : "MARK YOURSELF READY FIRST";
    }

    if (!fundingReady) {
      message("The match stake must be secured before either player can become ready or receive the DLS room code.", true);
    } else if (allReady) {
      message("Both players are ready. Now both players must enable IGEE AI Spectator before the match can begin.", false);
      if (consentPanel && !hasScrolledToConsent) {
        hasScrolledToConsent = true;
        consentPanel.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } else if (myReady && !opponentReady) {
      hasScrolledToConsent = false;
      message("You're ready. Your opponent has not confirmed yet. You can send them a dashboard notification.", false);
    } else if (!myReady && opponentReady) {
      hasScrolledToConsent = false;
      message("Your opponent is ready. Confirm when you're ready so the match can begin.", false);
    } else {
      hasScrolledToConsent = false;
      message("Confirm when you're ready. Your opponent will be able to see your status.", false);
    }
  }

  async function load() {
    if (busy) return;
    if (!matchId) {
      message("No match ID was supplied. Open this room from your IGEE ARENA match.", true);
      readyBtn.disabled = true;
      if (notifyBtn) notifyBtn.disabled = true;
      return;
    }

    const { data: authData, error: authError } = await client.auth.getUser();
    if (authError) throw authError;
    if (!authData.user) {
      message("Please sign in to open this match room.", true);
      readyBtn.disabled = true;
      return;
    }
    currentUserId = authData.user.id;

    const { data, error } = await client
      .from("arena_matches")
      .select("id,player_one_id,player_two_id,game_name,stake_amount,currency,funding_status,match_status,dls_room_code,dls_room_code_expires_at,player_one_ready,player_two_ready")
      .eq("id", matchId)
      .maybeSingle();

    if (error) throw error;
    if (!data) throw new Error("This match could not be found or you are not a participant.");
    if (![data.player_one_id, data.player_two_id].includes(currentUserId)) {
      throw new Error("You are not a participant in this match.");
    }
    if (!isDls(data.game_name)) {
      throw new Error("This room currently supports DLS Friend Match only.");
    }

    currentMatch = data;
    render();
    if (data.funding_status !== "reserved") return;

    if (!data.dls_room_code ||
        (data.dls_room_code_expires_at &&
         new Date(data.dls_room_code_expires_at).getTime() <= Date.now())) {
      const { data: code, error: codeError } = await client.rpc(
        "assign_dls_room_code", { p_match_id: matchId }
      );
      if (codeError) throw codeError;
      currentMatch.dls_room_code = code;
      render();
    }
  }

  readyBtn.addEventListener("click", async () => {
    if (busy || !matchId) return;
    busy = true;
    readyBtn.disabled = true;
    try {
      const { data, error } = await client.rpc("set_arena_match_ready", {
        p_match_id: matchId,
        p_ready: true
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (row) {
        currentMatch.player_one_ready = row.player_one_ready;
        currentMatch.player_two_ready = row.player_two_ready;
        currentMatch.dls_room_code = row.dls_room_code;
      }
      message("Your ready status has been saved.", false);
    } catch (error) {
      message(error.message || "Could not save your ready status.", true);
    } finally {
      busy = false;
      await load().catch(error => message(error.message, true));
    }
  });

  if (notifyBtn) {
    notifyBtn.addEventListener("click", async () => {
      if (busy || !matchId) return;
      busy = true;
      notifyBtn.disabled = true;
      try {
        const { error } = await client.rpc("notify_arena_match_opponent", {
          p_match_id: matchId
        });
        if (error) throw error;
        message("Notification sent to your opponent's IGEE ARENA dashboard.", false);
      } catch (error) {
        message(error.message || "Could not notify your opponent.", true);
      } finally {
        busy = false;
        await load().catch(error => message(error.message, true));
      }
    });
  }

  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      const code = currentMatch && currentMatch.dls_room_code;
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        message("DLS Friend Match code copied. Both players must enter this exact code in DLS.", false);
      } catch (_) {
        const field = document.createElement("textarea");
        field.value = code;
        document.body.appendChild(field);
        field.select();
        const copied = document.execCommand("copy");
        field.remove();
        message(copied
          ? "DLS Friend Match code copied."
          : "Please copy the code manually: " + code, !copied);
      }
    });
  }

  load().catch(error => message(error.message || "Could not load DLS match coordination.", true));
  refreshTimer = window.setInterval(() => {
    load().catch(error => console.error("DLS match refresh failed:", error));
  }, 8000);
  window.addEventListener("beforeunload", () => {
    if (refreshTimer) window.clearInterval(refreshTimer);
  });
})();
