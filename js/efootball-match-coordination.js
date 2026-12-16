"use strict";

(function () {
  const client = window.igeeSupabase;
  const params = new URLSearchParams(window.location.search);
  const matchId = params.get("match_id") || params.get("id");
  const panel = document.getElementById("efootballMatchCoordination");
  const dlsPanel = document.getElementById("dlsMatchCoordination");
  const fundingBadge = document.getElementById("efootballFundingState");
  const roomNumber = document.getElementById("efootballRoomNumber");
  const roomMessage = document.getElementById("efootballRoomMessage");
  const status = document.getElementById("efootballMatchStatus");
  if (!client || !panel || !dlsPanel) return;

  let userId = null;
  let timer = null;
  let loading = false;

  function isEfootball(name) {
    return String(name || "").toLowerCase().includes("efootball");
  }

  async function refresh() {
    if (loading || !matchId) return;
    loading = true;
    try {
      const { data: auth, error: authError } = await client.auth.getUser();
      if (authError) throw authError;
      if (!auth.user) throw new Error("Sign in to view this match.");
      userId = auth.user.id;

      const { data, error } = await client
        .from("arena_matches")
        .select("id,player_one_id,player_two_id,game_name,funding_status,match_status,player_one_ready,player_two_ready")
        .eq("id", matchId)
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Match not found or access denied.");
      if (![data.player_one_id, data.player_two_id].includes(userId)) {
        throw new Error("You are not a participant in this match.");
      }

      if (!isEfootball(data.game_name)) {
        panel.classList.add("hidden");
        dlsPanel.classList.remove("hidden");
        return;
      }

      panel.classList.remove("hidden");
      dlsPanel.classList.add("hidden");

      const funded = data.funding_status === "reserved";
      fundingBadge.textContent = funded ? "✓ BOTH STAKES SECURED" : "🔒 STAKE NOT SECURED";
      fundingBadge.classList.toggle("ready", funded);

      if (!funded) {
        roomNumber.textContent = "ROOM NUMBER LOCKED";
        roomMessage.textContent = "The room number will not be shown until the backend confirms that both players' stakes are reserved.";
        status.textContent = "Waiting for confirmed funding. Do not share or enter a room number outside this funded challenge.";
      } else if (data.match_status !== "scheduled") {
        roomNumber.textContent = "MATCH IN PROGRESS";
        roomMessage.textContent = "Room details are no longer being issued for this match.";
        status.textContent = "Match status: " + data.match_status + ".";
      } else {
        roomNumber.textContent = "WAITING FOR AI ROOM CAPTURE";
        roomMessage.textContent = "Both stakes are secured. The next connection is the Android Match Assistant reading Player A's eFootball room number and securely delivering it to this match.";
        status.textContent = "Funding confirmed. AI room-number recognition and automatic delivery are not connected yet.";
      }
    } catch (error) {
      status.textContent = error.message || "Could not load eFootball match status.";
      fundingBadge.textContent = "STATUS UNAVAILABLE";
      fundingBadge.classList.remove("ready");
      roomNumber.textContent = "ROOM NUMBER LOCKED";
    } finally {
      loading = false;
    }
  }

  refresh();
  timer = window.setInterval(() => {
    if (!document.hidden) refresh();
  }, 8000);
  window.addEventListener("beforeunload", () => {
    if (timer) window.clearInterval(timer);
  });
})();
