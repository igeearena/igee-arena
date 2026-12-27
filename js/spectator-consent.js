"use strict";

(function () {
  const supabase = window.igeeSupabase;
  const root = document.getElementById("spectatorConsent");
  if (!root || !supabase) return;

  const type = root.dataset.matchType === "team" ? "team" : "1v1";
  const params = new URLSearchParams(window.location.search);
  let targetId = type === "team"
    ? (params.get("team_challenge_id") || params.get("challenge_id"))
    : (params.get("match_id") || params.get("id"));

  const statusEl = document.getElementById("spectatorConsentStatus");
  const playersEl = document.getElementById("spectatorParticipants");
  const allowBtn = document.getElementById("allowSpectatorBtn");
  const refreshBtn = document.getElementById("refreshSpectatorBtn");
  const nativeStartBtn = document.getElementById("startNativeSpectatorBtn");
  const sideSelect = document.getElementById("spectatorPlayerSide");
  const saveSideBtn = document.getElementById("saveSpectatorSideBtn");
  const sideStatusEl = document.getElementById("spectatorSideStatus");
  let sideRows = [];
  const platform = detectPlatform();
  let currentUser = null;
  let matchReady = type !== "1v1";
  let lastParticipantRows = [];
  let loading = false;
  let refreshTimer = null;

  function detectPlatform() {
    const ua = navigator.userAgent || "";
    if (/Android/i.test(ua)) return "android";
    if (/iPad/i.test(ua)) return "ipados";
    if (/iPhone|iPod/i.test(ua)) return "ios";
    if (/Windows/i.test(ua)) return "windows";
    if (/Macintosh|Mac OS/i.test(ua)) return "macos";
    return "web";
  }

  function status(message, isError) {
    statusEl.textContent = message;
    statusEl.className = isError ? "spectator-message error" : "spectator-message";
  }

  function renderParticipants(rows) {
    lastParticipantRows = rows;
    playersEl.replaceChildren();
    const approved = rows.filter(row => row.consented).length;

    rows.forEach((player, index) => {
      const item = document.createElement("div");
      item.className = "spectator-player";

      const identity = document.createElement("div");
      identity.style.display = "grid";
      identity.style.gap = "5px";

      const name = document.createElement("strong");
      name.textContent = player.player_id === currentUser.id
        ? (player.nickname || "You") + " (YOU)"
        : (player.nickname || "Player " + (index + 1));

      const detail = document.createElement("span");
      const gameSide = player.chosen_side ? "DLS " + player.chosen_side + " · " : "";
      const side = type === "team" && player.team_side
        ? "Team " + player.team_side + " · "
        : "";
      detail.textContent = gameSide + side + (player.public_player_id
        ? "Player ID: " + player.public_player_id
        : "Participant " + (index + 1));

      identity.append(name, detail);

      const badge = document.createElement("b");
      badge.className = player.consented
        ? "spectator-pill enabled"
        : "spectator-pill pending";
      badge.textContent = player.consented
        ? "AI SPECTATOR ENABLED"
        : "NOT ENABLED";

      const capture = document.createElement("span");
      capture.className = "spectator-capture-state";
      const beam = document.createElement("span");
      beam.className = "spectator-red-beam" + (player.capture_active ? " is-live" : "");
      beam.setAttribute("aria-hidden", "true");
      const captureLabel = document.createElement("span");
      captureLabel.className = "spectator-capture-label";
      captureLabel.textContent = player.capture_active ? "LIVE RECORDING" : "NOT RECORDING";
      capture.append(beam, captureLabel);
      capture.setAttribute("aria-label", player.capture_active ? "AI Spectator is recording this device" : "AI Spectator is not recording this device");
      capture.setAttribute("aria-disabled", "true");

      item.append(identity, badge, capture);
      playersEl.appendChild(item);
    });

    const all = rows.length > 0 && approved === rows.length;
    const sidesComplete = type !== "1v1" || (rows.length === 2 && rows.every(row => row.chosen_side) && rows[0].chosen_side !== rows[1].chosen_side);
    if (sideSelect && type === "1v1") {
      const me = rows.find(row => row.player_id === currentUser.id);
      sideSelect.value = me?.chosen_side || "";
      sideSelect.disabled = !me?.consented || loading || Boolean(me?.chosen_side);
      saveSideBtn.disabled = !me?.consented || !sideSelect.value || loading || Boolean(me?.chosen_side);
      sideStatusEl.textContent = sidesComplete
        ? "Both players selected opposite DLS sides. Player-side mapping is ready."
        : "Waiting for both players to select opposite DLS sides. Automatic settlement stays locked until this is complete.";
    }
    if (nativeStartBtn) nativeStartBtn.classList.toggle("hidden", !(matchReady && all && sidesComplete && type === "1v1" && platform === "android" && window.igeeNative));
    status(
      !matchReady
        ? "Both players must mark themselves READY before enabling AI Spectator."
        : all
          ? "All " + approved + " participants have enabled AI Spectator. Match-start protection is active."
          : approved + " of " + rows.length + " participants have enabled AI Spectator. The match cannot start until everyone approves.",
      false
    );

    const me = rows.find(row => row.player_id === currentUser.id);
    allowBtn.disabled = !matchReady || !me || Boolean(me.consented) || loading;
    allowBtn.textContent = me?.consented
      ? "AI SPECTATOR ENABLED"
      : (!matchReady ? "WAITING FOR BOTH PLAYERS TO BE READY" : "ALLOW IGEE AI SPECTATOR");
  }

  window.addEventListener("igee-match-loaded", event => {
    const resolved = event.detail && event.detail.matchId;
    if (resolved && type === "1v1" && resolved !== targetId) {
      targetId = resolved;
      load().catch(error => status(error.message || "Could not load spectator participants.", true));
    }
  });

  window.addEventListener("igee-dls-readiness", event => {
    matchReady = Boolean(event.detail && event.detail.allReady);
    if (lastParticipantRows.length) renderParticipants(lastParticipantRows);
  });

  async function load() {
    if (loading) return;
    if (!targetId) {
      status(type === "team"
        ? "This team room needs a real team challenge ID in the link (?team_challenge_id=...). Open it from your team challenge."
        : "This match room needs a real match ID in the link (?match_id=...). Open it from your match.",
        true);
      allowBtn.disabled = true;
      return;
    }

    const auth = await supabase.auth.getUser();
    currentUser = auth.data && auth.data.user;
    if (!currentUser) {
      status("Please sign in to view and enable AI Spectator for this match.", true);
      allowBtn.disabled = true;
      return;
    }

    const { data, error } = await supabase.rpc("get_spectator_consent_status", {
      p_match_type: type,
      p_match_id: targetId
    });
    if (error) throw error;
    const rows = data || [];
    if (!rows.length) throw new Error("No participants were found for this match.");
    if (!rows.some(row => row.player_id === currentUser.id)) {
      throw new Error("You are not a participant in this match.");
    }

    const captureResult = await supabase.rpc("get_spectator_capture_status", {
      p_match_type: type,
      p_match_id: targetId
    });
    if (captureResult.error) throw captureResult.error;
    const captureByPlayer = new Map((captureResult.data || []).map(row => [row.player_id, row]));
    let sideByPlayer = new Map();
    if (type === "1v1") {
      const sideResult = await supabase.rpc("get_spectator_player_sides", { p_match_id: targetId });
      if (sideResult.error) throw sideResult.error;
      sideByPlayer = new Map((sideResult.data || []).map(row => [row.player_id, row.chosen_side]));
    }
    renderParticipants(rows.map(row => ({
      ...row,
      chosen_side: sideByPlayer.get(row.player_id) || null,
      capture_active: Boolean(captureByPlayer.get(row.player_id)?.capture_active)
    })));
  }

  allowBtn.addEventListener("click", async function () {
    if (loading || !currentUser || !targetId) return;
    loading = true;
    allowBtn.disabled = true;
    status("Saving your spectator permission…", false);
    try {
      const { data, error } = await supabase.rpc("set_spectator_match_consent", {
        p_match_type: type,
        p_match_id: targetId,
        p_platform: platform,
        p_allowed: true
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      status(
        "Your permission is saved. " + (result?.consented_count ?? 0) +
        " of " + (result?.participant_count ?? 0) + " participants have approved.",
        false
      );
      await load();
    } catch (error) {
      status(error.message || "Could not save your permission.", true);
    } finally {
      loading = false;
      await load().catch(error => status(error.message, true));
    }
  });

  if (saveSideBtn) {
    saveSideBtn.addEventListener("click", async () => {
      if (loading || !targetId || !sideSelect?.value) return;
      loading = true;
      saveSideBtn.disabled = true;
      try {
        const { error } = await supabase.rpc("set_spectator_player_side", {
          p_match_id: targetId,
          p_side: sideSelect.value
        });
        if (error) throw error;
        sideStatusEl.textContent = "Your DLS side is saved. Your opponent must select the opposite side.";
        await load();
      } catch (error) {
        sideStatusEl.textContent = error.message || "Could not save your DLS side.";
      } finally {
        loading = false;
        await load().catch(error => status(error.message, true));
      }
    });
  }

  refreshBtn.addEventListener("click", () => load().catch(error => status(error.message, true)));

  if (nativeStartBtn) {
    nativeStartBtn.addEventListener("click", () => {
      if (type !== "1v1" || platform !== "android" || !window.igeeNative || !targetId) {
        status("Open this same match inside the official IGEE ARENA Android app. Both players must start capture on their own devices.", true);
        return;
      }
      nativeStartBtn.disabled = true;
      nativeStartBtn.textContent = "CONNECTING TO DEVICE…";
      status("Requesting Android screen-capture permission for your device…", false);
      window.igeeNative.postMessage(JSON.stringify({ type: "startSpectator", matchId: targetId }));
    });
  }
  load().catch(error => status(error.message || "Could not load match participants.", true));

  refreshTimer = window.setInterval(() => {
    load().catch(error => console.warn("Spectator status refresh:", error.message));
  }, 7000);

  window.addEventListener("beforeunload", () => {
    if (refreshTimer) window.clearInterval(refreshTimer);
  });
})();
