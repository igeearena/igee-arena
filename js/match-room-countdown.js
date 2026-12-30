"use strict";
(function () {
  const client = window.igeeSupabase;
  const params = new URLSearchParams(window.location.search);
  const matchId = params.get("match_id") || params.get("id");
  const display = document.getElementById("matchCountdown");
  const hint = display && display.parentElement ? display.parentElement.querySelector("p") : null;
  if (!client || !matchId || !display) return;

  let startAt = null;
  let pollTimer = null;
  let tickTimer = null;
  let busy = false;
  let completed = false;

  function setHint(value) {
    if (hint) hint.textContent = value;
  }

  function tick() {
    if (!startAt) {
      display.textContent = "--:--:--";
      setHint("Waiting for both players to confirm READY.");
      return;
    }
    const remaining = startAt - Date.now();
    if (remaining > 0) {
      const seconds = Math.ceil(remaining / 1000);
      display.textContent = "00:00:" + String(seconds).padStart(2, "0");
      setHint("Both players are ready. Opening the match in " + seconds + "…");
      return;
    }
    display.textContent = "00:00:00";
    setHint("START NOW — both players should open Dream League Soccer and enter the shared Friend Match code.");
    if (!completed) {
      completed = true;
      window.dispatchEvent(new CustomEvent("igee-dls-countdown-complete", {
        detail: { matchId: matchId }
      }));
    }
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  async function poll() {
    if (busy) return;
    busy = true;
    try {
      const { data, error } = await client
        .from("arena_matches")
        .select("start_countdown_at,player_one_ready,player_two_ready,funding_status,match_status")
        .eq("id", matchId)
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Match not found.");
      if (data.start_countdown_at) {
        const parsed = new Date(data.start_countdown_at).getTime();
        if (Number.isFinite(parsed)) {
          startAt = parsed;
          if (!tickTimer) tickTimer = setInterval(tick, 100);
          tick();
          if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
        }
      } else {
        startAt = null;
        tick();
      }
    } catch (error) {
      console.warn("Could not check shared DLS countdown:", error);
      setHint("Waiting for the shared start signal. Keep this room open.");
    } finally {
      busy = false;
    }
  }

  tick();
  poll();
  pollTimer = setInterval(poll, 1000);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) poll();
  });
  window.addEventListener("beforeunload", function () {
    if (pollTimer) clearInterval(pollTimer);
    if (tickTimer) clearInterval(tickTimer);
  });
})();