"use strict";

(function () {
  const client = window.igeeSupabase;
  const params = new URLSearchParams(window.location.search);
  const matchId = params.get("match_id") || params.get("id");
  const panel = document.getElementById("efootballMatchCoordination");
  const dlsPanel = document.getElementById("dlsMatchCoordination");
  const fundingBadge = document.getElementById("efootballFundingState");
  const roomNumber = document.getElementById("efootballRoomNumber");
  const passwordWrap = document.getElementById("efootballPasswordWrap");
  const roomPassword = document.getElementById("efootballRoomPassword");
  const copyButton = document.getElementById("copyEfootballRoomDetails");
  const roomMessage = document.getElementById("efootballRoomMessage");
  const status = document.getElementById("efootballMatchStatus");
  if (!client || !panel || !dlsPanel) return;

  let timer = null;
  let loading = false;
  let currentDetails = null;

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

      const { data, error } = await client
        .from("arena_matches")
        .select("id,player_one_id,player_two_id,game_name,funding_status,match_status,player_one_ready,player_two_ready")
        .eq("id", matchId)
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Match not found or access denied.");
      if (![data.player_one_id, data.player_two_id].includes(auth.user.id)) {
        throw new Error("You are not a participant in this match.");
      }
      if (!isEfootball(data.game_name)) throw new Error("This is not an eFootball match.");

      panel.classList.remove("hidden");
      dlsPanel.classList.add("hidden");

      const funded = data.funding_status === "reserved";
      fundingBadge.textContent = funded ? "✓ BOTH STAKES SECURED" : "🔒 STAKE NOT SECURED";
      fundingBadge.classList.toggle("ready", funded);
      currentDetails = null;
      if (copyButton) copyButton.disabled = true;
      if (passwordWrap) passwordWrap.hidden = true;

      if (!funded) {
        roomNumber.textContent = "ROOM NUMBER LOCKED";
        roomMessage.textContent = "The room number and password stay hidden until the backend confirms both players' stakes are reserved.";
        status.textContent = "Waiting for confirmed funding. Do not use a room number outside this funded challenge.";
        return;
      }
      if (data.match_status !== "scheduled") {
        roomNumber.textContent = "MATCH IN PROGRESS";
        roomMessage.textContent = "This match is no longer accepting room details.";
        status.textContent = "Match status: " + data.match_status + ".";
        return;
      }

      const { data: details, error: detailsError } = await client.rpc(
        "get_efootball_room_details", { p_match_id: matchId }
      );
      if (detailsError) throw detailsError;
      const item = Array.isArray(details) ? details[0] : details;
      if (item && item.room_number) {
        currentDetails = item;
        roomNumber.textContent = item.room_number;
        if (item.room_password) {
          roomPassword.textContent = item.room_password;
          passwordWrap.hidden = false;
        }
        if (copyButton) copyButton.disabled = false;
        roomMessage.textContent = "Your funded eFootball room details are ready. Copy them and enter the room in eFootball Friend Match.";
        status.textContent = "Match Ready — View Match Details. Both players' stakes are secured.";
      } else {
        roomNumber.textContent = "WAITING FOR AI ROOM CAPTURE";
        roomMessage.textContent = "Both stakes are secured. Player A must create the Friend Match room. IGEE Match Assistant will read the room number and publish it here.";
        status.textContent = "Funding confirmed. Waiting for the Match Assistant to publish the captured room number.";
      }
    } catch (error) {
      status.textContent = error.message || "Could not load eFootball match status.";
      fundingBadge.textContent = "STATUS UNAVAILABLE";
      fundingBadge.classList.remove("ready");
      roomNumber.textContent = "ROOM NUMBER LOCKED";
      if (copyButton) copyButton.disabled = true;
    } finally {
      loading = false;
    }
  }

  if (copyButton) {
    copyButton.addEventListener("click", async function () {
      if (!currentDetails || !currentDetails.room_number) return;
      const value = "eFootball Room Number: " + currentDetails.room_number +
        (currentDetails.room_password ? "\nRoom Password: " + currentDetails.room_password : "");
      try {
        await navigator.clipboard.writeText(value);
        status.textContent = "eFootball match details copied. Open eFootball Friend Match to join.";
      } catch (_) {
        status.textContent = "Copy was unavailable. Please select and copy the room details manually.";
      }
    });
  }

  refresh();
  timer = window.setInterval(function () {
    if (!document.hidden) refresh();
  }, 8000);
  window.addEventListener("beforeunload", function () {
    if (timer) window.clearInterval(timer);
  });
})();
