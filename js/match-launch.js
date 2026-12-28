"use strict";

(function () {
  const client = window.igeeSupabase;
  const panel = document.getElementById("matchLaunchPanel");
  if (!client || !panel) return;

  const select = document.getElementById("spectatorGameSelect");
  const saveBtn = document.getElementById("saveSpectatorGame");
  const startBtn = document.getElementById("startMatchButton");
  const statusEl = document.getElementById("matchLaunchStatus");
  const countdownEl = document.getElementById("sharedStartCountdown");
  const hintEl = document.getElementById("sharedStartHint");
  let matchId = new URLSearchParams(location.search).get("match_id") || new URLSearchParams(location.search).get("id");
  let userId = null;
  let row = null;
  let busy = false;
  let pollTimer = null;
  let tickTimer = null;
  let launchTriggered = false;
  let sideMappingReady = false;
  let bothDevicesCapturing = false;

  function say(message, error) {
    statusEl.textContent = message;
    statusEl.classList.toggle("error", Boolean(error));
  }

  function selectedForMe() {
    if (!row || !userId) return null;
    return row.player_one_id === userId ? row.player_one_selected_app : row.player_two_selected_app;
  }

  function selectedForOpponent() {
    if (!row || !userId) return null;
    return row.player_one_id === userId ? row.player_two_selected_app : row.player_one_selected_app;
  }

  function updateCountdown() {
    if (!row || !row.start_countdown_at) {
      countdownEl.textContent = "--";
      hintEl.textContent = "Both players must select the same game first.";
      return;
    }
    const remaining = Math.max(0, Math.ceil((new Date(row.start_countdown_at).getTime() - Date.now()) / 1000));
    countdownEl.textContent = remaining > 0 ? String(remaining).padStart(2, "0") : "00";
    if (remaining > 0) {
      hintEl.textContent = "Both devices start together. Get ready to open " + (row.player_one_selected_app || "the selected game") + ".";
    } else {
      hintEl.textContent = "START NOW — launching the selected game.";
      if (!launchTriggered) {
        launchTriggered = true;
        const game = row.player_one_selected_app || "dream league soccer";
        if (window.igeeNative && typeof window.igeeNative.postMessage === "function") {
          window.igeeNative.postMessage(JSON.stringify({ type: "launchGame", game: game }));
          say("Countdown complete. IGEE ARENA is asking Android to open " + game + ".", false);
        } else {
          say("Countdown complete. Open " + game + " manually on this device. Automatic launch works inside the updated IGEE ARENA Android app.", false);
        }
      }
      const nativeButton = document.getElementById("startNativeSpectatorBtn");
      if (nativeButton && !nativeButton.classList.contains("hidden")) {
        nativeButton.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }

  function render() {
    if (!row) return;
    const mine = selectedForMe();
    const theirs = selectedForOpponent();
    const bothSelectedSame = Boolean(mine && theirs && mine === theirs);
    const countdownStarted = Boolean(row.start_countdown_at);
    select.value = mine || "dream league soccer";
    saveBtn.disabled = busy || countdownStarted || !row.player_one_ready || !row.player_two_ready || row.funding_status !== "reserved";
    startBtn.disabled = busy || !bothSelectedSame || !sideMappingReady || !bothDevicesCapturing || countdownStarted;
    startBtn.textContent = countdownStarted ? "MATCH COUNTDOWN STARTED" : "START MATCH";

    if (countdownStarted) {
      say("Both players selected " + row.player_one_selected_app + ". The shared countdown is active.", false);
    } else if (bothSelectedSame && !sideMappingReady) {
      say("IGEE ARENA is still confirming the two automatic player-side assignments.", false);
    } else if (bothSelectedSame && !bothDevicesCapturing) {
      say("Both players must start device screen capture and show LIVE RECORDING before the countdown can begin.", false);
    } else if (bothSelectedSame) {
      say("Both players selected " + mine + " and player-side mapping is confirmed. Either player can press START MATCH.", false);
    } else if (mine && theirs && mine !== theirs) {
      say("Your selection: " + mine + ". Opponent selection: " + theirs + ". Select the same game to continue.", true);
    } else if (mine) {
      say("Your selection is saved: " + mine + ". Waiting for your opponent to choose the same game.", false);
    } else {
      say("Choose the game you and your opponent are about to play.", false);
    }
    updateCountdown();
  }

  async function load() {
    if (!matchId || busy) return;
    const auth = await client.auth.getUser();
    userId = auth.data && auth.data.user && auth.data.user.id;
    if (!userId) {
      say("Sign in to coordinate this match.", true);
      return;
    }
    const columns = "id,player_one_id,player_two_id,game_name,funding_status,match_status,player_one_ready,player_two_ready,player_one_selected_app,player_two_selected_app,start_countdown_at,created_at";
    let result = await client.from("arena_matches").select(columns).eq("id", matchId).maybeSingle();
    if (result.error) throw result.error;
    row = result.data;
    if (!row || ![row.player_one_id, row.player_two_id].includes(userId)) {
      const fallback = await client.from("arena_matches").select(columns)
        .or("player_one_id.eq." + userId + ",player_two_id.eq." + userId)
        .in("match_status", ["scheduled", "in_progress"])
        .order("created_at", { ascending: false }).limit(30);
      if (fallback.error) throw fallback.error;
      row = (fallback.data || [])[0] || null;
      if (row) {
        matchId = row.id;
        const url = new URL(window.location.href);
        url.searchParams.set("match_id", matchId);
        window.history.replaceState({}, "", url.toString());
      }
    }
    if (!row) throw new Error("No active match for this account was found. Open My Matches and choose the funded match.");
    if (![row.player_one_id, row.player_two_id].includes(userId)) throw new Error("The selected match does not belong to this signed-in account.");
    const sideResult = await client.rpc("get_spectator_player_sides", { p_match_id: matchId });
    if (sideResult.error) throw sideResult.error;
    const sideRows = sideResult.data || [];
    sideMappingReady = sideRows.length === 2 &&
      sideRows.every(item => item.chosen_side === "LEFT" || item.chosen_side === "RIGHT") &&
      sideRows[0].chosen_side !== sideRows[1].chosen_side;
    const captureResult = await client.rpc("get_spectator_capture_status", {
      p_match_type: "1v1",
      p_match_id: matchId
    });
    if (captureResult.error) throw captureResult.error;
    const captureRows = captureResult.data || [];
    bothDevicesCapturing = captureRows.length === 2 && captureRows.every(item => item.capture_active === true);
    if (row.match_status !== "scheduled" && !row.start_countdown_at) throw new Error("This match is no longer waiting to start.");
    render();
  }

  saveBtn.addEventListener("click", async function () {
    if (busy || !matchId) return;
    busy = true;
    saveBtn.disabled = true;
    try {
      const { error } = await client.rpc("set_arena_match_selected_app", {
        p_match_id: matchId,
        p_app: select.value
      });
      if (error) throw error;
      say("Your game selection has been saved. Waiting for your opponent to choose the same game.", false);
    } catch (error) {
      say(error.message || "Could not save your game selection.", true);
    } finally {
      busy = false;
      await load().catch(error => say(error.message, true));
    }
  });

  startBtn.addEventListener("click", async function () {
    if (busy || !matchId) return;
    busy = true;
    startBtn.disabled = true;
    try {
      const { data, error } = await client.rpc("start_arena_match_countdown", {
        p_match_id: matchId
      });
      if (error) throw error;
      say("Five-second countdown started for both players.", false);
      await load();
    } catch (error) {
      say(error.message || "Could not start the match countdown.", true);
    } finally {
      busy = false;
      await load().catch(error => say(error.message, true));
    }
  });

  window.addEventListener("igee-match-loaded", event => {
    if (event.detail && event.detail.matchId) {
      matchId = event.detail.matchId;
      load().catch(error => say(error.message, true));
    }
  });

  load().catch(error => say(error.message || "Could not load match launch controls.", true));
  pollTimer = window.setInterval(() => load().catch(error => say(error.message, true)), 2500);
  tickTimer = window.setInterval(updateCountdown, 250);
  window.addEventListener("beforeunload", () => {
    if (pollTimer) clearInterval(pollTimer);
    if (tickTimer) clearInterval(tickTimer);
  });
})();
