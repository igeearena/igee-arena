"use strict";

(function () {
  const client = window.igeeSupabase;
  const params = new URLSearchParams(window.location.search);
  let matchId = params.get("match_id") || params.get("id");
  const codeEl = document.getElementById("dlsRoomCode");
  const codeWrap = document.getElementById("dlsRoomCodeWrap");
  const pendingEl = document.getElementById("dlsRoomPending");
  const copyBtn = document.getElementById("copyDlsRoomCode");
  const readyBtn = document.getElementById("dlsReadyButton");
  const notifyBtn = document.getElementById("notifyOpponentButton");
  const statusEl = document.getElementById("dlsCoordinationStatus");
  const readinessEl = document.getElementById("dlsReadiness");
  const detailsEl = document.getElementById("dlsMatchDetails");
  const prep = {
    status: document.getElementById("prepStatus"), id: document.getElementById("prepMatchId"),
    you: document.getElementById("prepYourName"), youId: document.getElementById("prepYourPlayerId"),
    opponent: document.getElementById("prepOpponentName"), opponentId: document.getElementById("prepOpponentPlayerId"),
    game: document.getElementById("prepGame"), mode: document.getElementById("prepGameMode"),
    state: document.getElementById("prepMatchState"), stake: document.getElementById("prepStake"),
    activeEmpty: document.getElementById("activeMatchEmpty"), activeSummary: document.getElementById("activeMatchSummary"),
    activeStatus: document.getElementById("activeMatchStatus"), activeId: document.getElementById("activeMatchId"),
    activeText: document.getElementById("activeMatchSummaryText"), activeTitle: document.getElementById("activeMatchTitle"),
    activeHint: document.getElementById("activeMatchHint")
  };
  if (!client || !readyBtn || !statusEl) return;

  let currentUserId = null;
  let currentMatch = null;
  let busy = false;
  let refreshTimer = null;

  function message(text, isError) {
    statusEl.textContent = text;
    statusEl.classList.toggle("error", Boolean(isError));
  }

  function isDls(gameName) {
    const value = String(gameName || "").toLowerCase();
    return /\bdls\b/.test(value) || value.includes("dream league soccer");
  }

  function render() {
    if (!currentMatch) return;
    const match = currentMatch;
    const isPlayerOne = currentUserId === match.player_one_id;
    const myReady = isPlayerOne ? match.player_one_ready : match.player_two_ready;
    const opponentReady = isPlayerOne ? match.player_two_ready : match.player_one_ready;
    const allReady = Boolean(match.player_one_ready && match.player_two_ready);
    const bothPlayersJoined = Boolean(match.player_one_id && match.player_two_id && match.player_one_id !== match.player_two_id);
    const funded = bothPlayersJoined && match.funding_status === "reserved";
    if (prep.status) prep.status.textContent = match.match_status === "in_progress" ? "IN PROGRESS" : "SCHEDULED";
    if (prep.id) prep.id.textContent = "Match ID: " + match.id;
    if (prep.game) prep.game.textContent = match.game_name || "DLS";
    if (prep.mode) prep.mode.textContent = "Dream League Live · Friend Match";
    if (prep.state) prep.state.textContent = String(match.match_status || "waiting").replace(/_/g, " ").toUpperCase();
    if (prep.stake) prep.stake.textContent = (match.currency || "NGN") + " " + Number(match.stake_amount || 0).toLocaleString();
    if (prep.activeEmpty) prep.activeEmpty.classList.add("hidden");
    if (prep.activeSummary) prep.activeSummary.classList.remove("hidden");
    if (prep.activeStatus) prep.activeStatus.textContent = match.match_status === "in_progress" ? "MATCH IN PROGRESS" : (funded ? "FUNDED MATCH READY" : "MATCH CREATED");
    if (prep.activeId) prep.activeId.textContent = "Match ID: " + match.id;
    if (prep.activeText) prep.activeText.textContent = (match.game_name || "DLS") + " · " + (match.currency || "NGN") + " " + Number(match.stake_amount || 0).toLocaleString() + " · " + (allReady ? "Both players READY" : (myReady ? "You are READY; waiting for opponent" : "Waiting for both players to confirm READY"));
    const fundingReady = funded;
    window.dispatchEvent(new CustomEvent("igee-dls-readiness", {
      detail: { allReady: allReady }
    }));

    if (detailsEl) {
      detailsEl.textContent =
        match.game_name + " · " + match.currency + " " +
        Number(match.stake_amount).toLocaleString();
    }

    const codeAvailable = isDls(match.game_name) && fundingReady && Boolean(match.dls_room_code);
    if (codeEl) codeEl.textContent = codeAvailable ? match.dls_room_code : "Preparing code…";
    if (codeWrap) codeWrap.hidden = !codeAvailable;
    if (pendingEl) {
      pendingEl.hidden = codeAvailable || !isDls(match.game_name);
      pendingEl.textContent = !bothPlayersJoined
        ? "Waiting for Player B to join and secure their stake. Your DLS Friend Match code will appear automatically as soon as Player B stakes."
        : (!fundingReady
          ? "Player B has joined. The DLS Friend Match code will appear as soon as both players' stakes are secured."
          : "Both players are funded. Your shared DLS Friend Match code is being prepared.");
    }
    if (copyBtn) copyBtn.disabled = !codeAvailable;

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
    } else if (allReady && match.start_countdown_at) {
      message("Both players are ready. The shared five-second countdown is active. When it reaches zero, open Dream League Soccer and enter the shared Friend Match code.", false);
    } else if (allReady) {
      message("Both players are ready. Starting the shared five-second countdown…", false);
    } else if (myReady && !opponentReady) {
      message("You're ready. Your opponent has not confirmed yet. You can send them a dashboard notification.", false);
    } else if (!myReady && opponentReady) {

      message("Your opponent is ready. Confirm when you're ready so the match can begin.", false);
    } else {

      message("Confirm when you're ready. Your opponent will be able to see your status. The match starts automatically when both players are ready.", false);
    }
  }

  async function load() {
    if (busy) return;
    const { data: authData, error: authError } = await client.auth.getUser();
    if (authError) throw authError;
    if (!authData.user) {
      message("Please sign in to open this match room.", true);
      readyBtn.disabled = true;
      return;
    }
    currentUserId = authData.user.id;

    const columns = "id,player_one_id,player_two_id,game_name,stake_amount,currency,funding_status,match_status,dls_room_code,dls_room_code_expires_at,player_one_ready,player_two_ready,start_countdown_at,scheduled_at,started_at,created_at";
    let data = null;
    if (matchId) {
      const result = await client.from("arena_matches").select(columns).eq("id", matchId).maybeSingle();
      if (result.error) throw result.error;
      data = result.data;
      // A stale/deep-linked match ID must not strand a player on an empty room.
      if (data && ![data.player_one_id, data.player_two_id].includes(currentUserId)) data = null;
    }
    if (!data) {
      const result = await client.from("arena_matches").select(columns)
        .or("player_one_id.eq." + currentUserId + ",player_two_id.eq." + currentUserId)
        .in("match_status", ["scheduled", "in_progress"])
        .order("created_at", { ascending: false }).limit(50);
      if (result.error) throw result.error;
      data = (result.data || []).find(row => isDls(row.game_name)) || null;
    }
    if (data) {
      matchId = data.id;
      const url = new URL(window.location.href);
      url.searchParams.set("match_id", matchId);
      window.history.replaceState({}, "", url.toString());
    }
    if (!data) {
      if (prep.activeTitle) prep.activeTitle.textContent = "No active DLS match found";
      if (prep.activeHint) prep.activeHint.textContent = "Create or join a DLS challenge first, then reopen this room.";
      if (prep.status) prep.status.textContent = "NO MATCH";
      if (prep.id) prep.id.textContent = "Match ID: Not assigned";
      message("No scheduled or in-progress DLS match was found for your account. Create or join a challenge first.", true);
      readyBtn.disabled = true;
      if (notifyBtn) notifyBtn.disabled = true;
      return;
    }
    if (![data.player_one_id, data.player_two_id].includes(currentUserId)) {
      throw new Error("You are not a participant in this match.");
    }
    if (!isDls(data.game_name)) {
      throw new Error("This room currently supports DLS Friend Match only.");
    }

    currentMatch = data;
    window.dispatchEvent(new CustomEvent("igee-match-loaded", { detail: { matchId: data.id } }));
    const playerResult = await client.from("profiles").select("id,nickname,player_id").in("id", [data.player_one_id, data.player_two_id]);
    const playerRows = playerResult.error ? [] : (playerResult.data || []);
    const me = playerRows.find(player => player.id === currentUserId);
    const opponent = playerRows.find(player => player.id !== currentUserId);
    if (prep.you) prep.you.textContent = me?.nickname || "You";
    if (prep.youId) prep.youId.textContent = "Your Player ID: " + (me?.player_id || "—");
    if (prep.opponent) prep.opponent.textContent = opponent?.nickname || "Opponent";
    if (prep.opponentId) prep.opponentId.textContent = "Opponent Player ID: " + (opponent?.player_id || "—");
    if (data.player_one_ready && data.player_two_ready && !data.start_countdown_at && data.funding_status === "reserved") {
      const { data: countdownAt, error: countdownError } = await client.rpc("start_arena_match_countdown", { p_match_id: data.id });
      if (countdownError) {
        console.error("Could not start shared DLS countdown:", countdownError);
        message("Both players are READY, but the shared countdown could not start: " + (countdownError.message || "Please refresh and try again."), true);
      } else {
        currentMatch.start_countdown_at = countdownAt;
        window.dispatchEvent(new CustomEvent("igee-dls-countdown-updated", { detail: { matchId: data.id, startAt: countdownAt } }));
      }
    }
    render();
    if (data.funding_status !== "reserved") return;

    if (data.player_one_id && data.player_two_id && data.player_one_id !== data.player_two_id &&
        data.funding_status === "reserved" &&
        (!data.dls_room_code ||
         (data.dls_room_code_expires_at &&
          new Date(data.dls_room_code_expires_at).getTime() <= Date.now()))) {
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
      if (row && row.all_players_ready) {
        const { data: countdownAt, error: countdownError } = await client.rpc("start_arena_match_countdown", { p_match_id: matchId });
        if (countdownError) throw countdownError;
        currentMatch.start_countdown_at = countdownAt;
        message("Both players are ready. Five-second countdown started. Get ready to open Dream League Soccer.", false);
      } else {
        message("Your READY status is saved. Waiting for the other player.", false);
      }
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
  }, 1500);
  window.addEventListener("beforeunload", () => {
    if (refreshTimer) window.clearInterval(refreshTimer);
  });
})();
