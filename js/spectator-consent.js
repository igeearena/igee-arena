"use strict";

(function () {
  const supabase = window.igeeSupabase;
  const root = document.getElementById("spectatorConsent");
  if (!root || !supabase) return;

  const type = root.dataset.matchType;
  const params = new URLSearchParams(window.location.search);
  const targetId = type === "team"
    ? params.get("team_challenge_id")
    : params.get("match_id");

  const statusEl = document.getElementById("spectatorConsentStatus");
  const playersEl = document.getElementById("spectatorParticipants");
  const allowBtn = document.getElementById("allowSpectatorBtn");
  const refreshBtn = document.getElementById("refreshSpectatorBtn");
  const platform = detectPlatform();
  let currentUser = null;
  let loading = false;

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

  function playerLabel(id, index) {
    return id === currentUser.id ? "You" : "Player " + (index + 1);
  }

  function renderParticipants(participants, consents) {
    playersEl.replaceChildren();
    const consentByPlayer = new Map(consents.map(row => [row.player_id, row]));
    let approved = 0;

    participants.forEach((participant, index) => {
      const consent = consentByPlayer.get(participant.player_id);
      const enabled = Boolean(consent && consent.consented);
      if (enabled) approved += 1;

      const item = document.createElement("div");
      item.className = "spectator-player";

      const name = document.createElement("strong");
      name.textContent = playerLabel(participant.player_id, index);

      const detail = document.createElement("span");
      detail.textContent = "Player " + (index + 1);

      const badge = document.createElement("b");
      badge.className = enabled ? "spectator-pill enabled" : "spectator-pill pending";
      badge.textContent = enabled ? "AI SPECTATOR ENABLED" : "NOT ENABLED";

      item.append(name, detail, badge);
      playersEl.appendChild(item);
    });

    const all = participants.length > 0 && approved === participants.length;
    status(
      all
        ? "All " + approved + " participants have enabled AI Spectator. The database will still enforce consent before the match starts."
        : approved + " of " + participants.length + " participants have enabled AI Spectator. Everyone must approve before the match can start.",
      false
    );
    allowBtn.disabled = !currentUser || !participants.some(p => p.player_id === currentUser.id) || Boolean(consentByPlayer.get(currentUser.id)?.consented) || loading;
    allowBtn.textContent = consentByPlayer.get(currentUser.id)?.consented
      ? "AI SPECTATOR ENABLED"
      : "ALLOW IGEE AI SPECTATOR";
  }

  async function load() {
    if (!targetId) {
      status(type === "team"
        ? "Open this page with ?team_challenge_id=YOUR_CHALLENGE_ID."
        : "Open this page with ?match_id=YOUR_MATCH_ID.", true);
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

    let participants = [];
    let query;
    if (type === "team") {
      const { data, error } = await supabase
        .from("team_challenge_members")
        .select("player_id,team_side,slot_number")
        .eq("challenge_id", targetId)
        .order("slot_number", { ascending: true });
      if (error) throw error;
      participants = data || [];
      query = supabase.from("spectator_match_consents")
        .select("player_id,consented,platform,consented_at")
        .eq("team_challenge_id", targetId);
    } else {
      const { data: match, error } = await supabase
        .from("arena_matches")
        .select("id,player_one_id,player_two_id,game_name,match_status")
        .eq("id", targetId)
        .maybeSingle();
      if (error) throw error;
      if (!match) throw new Error("Match not found or you do not have access to it.");
      participants = [match.player_one_id, match.player_two_id]
        .filter(Boolean).map(player_id => ({ player_id }));
      query = supabase.from("spectator_match_consents")
        .select("player_id,consented,platform,consented_at")
        .eq("arena_match_id", targetId);
    }

    if (!participants.some(p => p.player_id === currentUser.id)) {
      throw new Error("You are not a participant in this match.");
    }

    const { data: consents, error: consentError } = await query;
    if (consentError) throw consentError;
    renderParticipants(participants, consents || []);
  }

  allowBtn.addEventListener("click", async function () {
    if (loading || !currentUser) return;
    loading = true;
    allowBtn.disabled = true;
    status("Saving your spectator permission…", false);
    try {
      const { data, error } = await supabase.rpc("set_spectator_match_consent", {
        p_match_type: type === "team" ? "team" : "1v1",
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
      allowBtn.disabled = false;
      await load().catch(error => status(error.message, true));
    }
  });

  refreshBtn.addEventListener("click", () => load().catch(error => status(error.message, true)));
  load().catch(error => status(error.message || "Could not load match participants.", true));
  window.setInterval(() => load().catch(() => {}), 7000);
})();
