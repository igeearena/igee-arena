"use strict";
(function () {
  const client = window.igeeSupabase;
  const strong = document.querySelector(".timer strong");
  const hint = document.querySelector(".timer p");
  if (!client || !strong) return;

  let matchId = new URLSearchParams(location.search).get("match_id") || new URLSearchParams(location.search).get("id");
  let startAt = null;
  let pollTimer = null;
  let tickTimer = null;
  let busy = false;
  let lastStatus = "";

  function say(value) {
    if (hint) hint.textContent = value;
  }

  function tick() {
    if (!startAt) {
      strong.textContent = "-- : -- : --";
      if (!lastStatus) say("Waiting for both players to confirm READY.");
      return;
    }
    const remaining = Math.max(0, Math.ceil((startAt - Date.now()) / 1000));
    strong.textContent = "00 : 00 : " + String(remaining).padStart(2, "0");
    say(remaining > 0
      ? "Both players are READY. Opening the match in " + remaining + " seconds."
      : "Countdown complete — open Dream League Soccer and enter your shared Friend Match code.");
    if (remaining <= 0 && tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  async function poll() {
    if (busy || !matchId) return;
    busy = true;
    try {
      const { data, error } = await client.from("arena_matches")
        .select("id,player_one_id,player_two_id,player_one_ready,player_two_ready,funding_status,match_status,start_countdown_at")
        .eq("id", matchId).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Match not found.");
      if (data.start_countdown_at) {
        const value = new Date(data.start_countdown_at).getTime();
        if (Number.isFinite(value)) {
          startAt = value;
          lastStatus = "countdown";
          if (!tickTimer) tickTimer = setInterval(tick, 200);
          tick();
        }
      } else {
        startAt = null;
        if (data.player_one_ready && data.player_two_ready && data.funding_status === "reserved") {
          lastStatus = "both-ready";
          say("Both players are READY. Synchronizing the five-second countdown…");
        } else {
          lastStatus = "waiting";
          say("Waiting for both players to confirm READY.");
        }
        tick();
      }
    } catch (error) {
      console.warn("DLS countdown status check failed:", error);
      say("Could not refresh the shared countdown. Keep this room open and retry.");
    } finally {
      busy = false;
    }
  }

  window.addEventListener("igee-match-loaded", event => {
    if (event.detail && event.detail.matchId) {
      matchId = event.detail.matchId;
      poll();
    }
  });
  window.addEventListener("popstate", () => {
    matchId = new URLSearchParams(location.search).get("match_id") || new URLSearchParams(location.search).get("id");
    poll();
  });
  poll();
  pollTimer = setInterval(poll, 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
  window.addEventListener("beforeunload", () => {
    if (pollTimer) clearInterval(pollTimer);
    if (tickTimer) clearInterval(tickTimer);
  });
})();