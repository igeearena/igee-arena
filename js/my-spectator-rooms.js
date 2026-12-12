"use strict";

(async function loadMySpectatorRooms() {
  const root = document.getElementById("spectatorRoomList");
  if (!root || !window.igeeSupabase) return;
  const client = window.igeeSupabase;

  function showMessage(message, isError) {
    root.replaceChildren();
    const box = document.createElement("div");
    box.className = "empty-state";
    box.textContent = message;
    if (isError) box.style.borderColor = "#914b5a";
    root.appendChild(box);
  }

  try {
    const { data: authData, error: authError } = await client.auth.getUser();
    if (authError) throw authError;
    if (!authData.user) {
      showMessage("Sign in to see your ready and active match rooms.", true);
      return;
    }

    const { data, error } = await client.rpc("list_my_spectator_rooms");
    if (error) throw error;
    const rooms = data || [];
    root.replaceChildren();

    if (!rooms.length) {
      showMessage("You have no ready or active match rooms yet. When a real match or ready team challenge is created for your account, its AI Spectator room will appear here.");
      return;
    }

    rooms.forEach(room => {
      const card = document.createElement("article");
      card.className = "challenge-card";

      const top = document.createElement("div");
      top.className = "challenge-top";
      const heading = document.createElement("h3");
      heading.textContent = room.game_name || (room.match_type === "team" ? "Team match" : "1v1 match");
      const badge = document.createElement("span");
      badge.className = "status";
      badge.textContent = String(room.status || "READY").replaceAll("_", " ").toUpperCase();
      top.append(heading, badge);

      const details = document.createElement("div");
      details.className = "challenge-details";
      details.textContent = (room.match_type === "team" ? "TEAM MATCH" : "1v1 MATCH") +
        " · " + room.participant_count + " participants";

      const actions = document.createElement("div");
      actions.className = "challenge-actions";
      const link = document.createElement("a");
      link.className = "small-btn";
      link.href = room.match_type === "team"
        ? "team-match-room.html?team_challenge_id=" + encodeURIComponent(room.match_id)
        : "match-room.html?match_id=" + encodeURIComponent(room.match_id);
      link.textContent = "OPEN AI SPECTATOR ROOM";
      actions.appendChild(link);

      card.append(top, details, actions);
      root.appendChild(card);
    });
  } catch (error) {
    console.error("Could not load spectator rooms:", error);
    showMessage(error.message || "Could not load your match rooms. Please refresh.", true);
  }
})();
