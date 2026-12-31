"use strict";

(function () {
  const client = window.igeeSupabase;
  const form = document.getElementById("challengeForm");
  const messageBox = document.getElementById("formMessage");
  const list = document.getElementById("challengeList");
  const tabs = Array.from(document.querySelectorAll(".tab"));
  const opponentInput = document.getElementById("opponent");
  const stakeInput = document.getElementById("stake");
  const scheduleInput = document.getElementById("schedule");
  const submitButton = form && form.querySelector('button[type="submit"]');
  if (!client || !form || !list) return;

  let activeTab = "all";
  let rows = [];
  let busy = false;

  function showMessage(message, isError) {
    messageBox.style.display = "block";
    messageBox.textContent = message;
    messageBox.classList.toggle("error", Boolean(isError));
  }

  function hideMessage() {
    messageBox.style.display = "none";
    messageBox.textContent = "";
    messageBox.classList.remove("error");
  }

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(label, action, disabled) {
    const element = make("button", "small-btn", label);
    element.type = "button";
    element.disabled = Boolean(disabled);
    element.addEventListener("click", action);
    return element;
  }

  function empty(message) {
    list.replaceChildren(make("div", "empty-state", message));
  }

  function render() {
    const visible = rows.filter(row => {
      if (activeTab === "incoming") return row.opponent_id === currentUserId && row.status === "pending";
      if (activeTab === "outgoing") return row.created_by === currentUserId;
      if (activeTab === "active") return row.status === "accepted" && Boolean(row.match_id);
      return true;
    });

    list.replaceChildren();
    if (!visible.length) {
      const descriptions = {
        all: "No DLS challenges yet. Create a challenge to invite another player.",
        incoming: "You have no pending DLS challenges from other players.",
        outgoing: "You have not sent any DLS challenges yet.",
        active: "Accepted DLS matches will appear here."
      };
      empty(descriptions[activeTab]);
      return;
    }

    visible.forEach(row => {
      const incoming = row.opponent_id === currentUserId;
      const otherName = incoming
        ? (row.creator_nickname || "IGEE ARENA player")
        : (row.opponent_nickname || "Invited player");
      const otherId = incoming ? row.creator_player_id : row.opponent_player_id;
      const card = make("article", "challenge-card");
      const highlighted = new URLSearchParams(location.search).get("challenge_id") === row.id;
      if (highlighted) card.style.outline = "2px solid #a78bfa";

      const top = make("div", "challenge-top");
      top.append(
        make("h3", "", "DLS Friend Match"),
        make("span", "status", String(row.status).replaceAll("_", " ").toUpperCase())
      );

      const details = make("div", "challenge-details");
      details.textContent =
        (incoming ? "Challenged by " : "Invited player: ") + otherName +
        " · Player ID " + otherId +
        "\nStake: ₦" + Number(row.stake_amount).toLocaleString("en-NG") +
        "\nScheduled: " + new Date(row.scheduled_at).toLocaleString() +
        (row.rules ? "\nRules: " + row.rules : "");

      const actions = make("div", "challenge-actions");
      if (row.status === "pending" && incoming) {
        actions.append(
          button("ACCEPT & RESERVE BOTH STAKES", () => respond(row.id, true)),
          button("DECLINE", () => respond(row.id, false))
        );
      } else if (row.status === "pending" && !incoming) {
        actions.append(button("CANCEL CHALLENGE", () => cancel(row.id)));
      } else if (row.status === "accepted" && row.match_id) {
        const link = make("a", "small-btn", "OPEN DLS MATCH ROOM");
        link.href = "match-room.html?match_id=" + encodeURIComponent(row.match_id);
        actions.append(link);
      }

      card.append(top, details, actions);
      list.append(card);
      if (highlighted) card.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  let currentUserId = null;

  async function load() {
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError) throw authError;
    if (!auth.user) {
      empty("Please sign in to create or view DLS challenges.");
      form.querySelectorAll("input,select,textarea,button").forEach(el => el.disabled = true);
      return;
    }
    currentUserId = auth.user.id;

    const { data, error } = await client.rpc("get_my_dls_challenges");
    if (error) throw error;
    rows = data || [];
    render();
  }

  async function respond(id, accept) {
    if (busy) return;
    busy = true;
    try {
      const { data, error } = await client.rpc("respond_dls_challenge", {
        p_challenge_id: id,
        p_accept: accept
      });
      if (error) throw error;
      if (accept && data) {
        showMessage("Challenge accepted. Both players' stakes have been reserved. Your private DLS Friend Match room is ready.", false);
        window.location.href = "match-room.html?match_id=" + encodeURIComponent(data);
        return;
      }
      showMessage("You declined the DLS challenge.", false);
      await load();
    } catch (error) {
      showMessage(error.message || "Could not respond to this challenge.", true);
    } finally {
      busy = false;
    }
  }

  async function cancel(id) {
    if (busy) return;
    if (!confirm("Cancel this pending DLS challenge?")) return;
    busy = true;
    try {
      const { error } = await client.rpc("cancel_dls_challenge", {
        p_challenge_id: id
      });
      if (error) throw error;
      showMessage("Your DLS challenge has been cancelled.", false);
      await load();
    } catch (error) {
      showMessage(error.message || "Could not cancel this challenge.", true);
    } finally {
      busy = false;
    }
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    hideMessage();

    const opponent = opponentInput.value.trim();
    const stake = Number(stakeInput.value);
    const scheduled = new Date(scheduleInput.value);
    if (!/^[0-9]{6}$/.test(opponent)) {
      showMessage("Enter the opponent's six-digit IGEE ARENA Player ID.", true);
      opponentInput.focus();
      return;
    }
    if (!Number.isFinite(stake) || stake < 1000 || !Number.isInteger(stake)) {
      showMessage("The DLS minimum stake is ₦1,000. Enter a whole naira amount.", true);
      stakeInput.focus();
      return;
    }
    if (Number.isNaN(scheduled.getTime()) || scheduled.getTime() < Date.now() + 120000) {
      showMessage("Choose a match time at least two minutes from now.", true);
      scheduleInput.focus();
      return;
    }

    busy = true;
    submitButton.disabled = true;
    submitButton.textContent = "SENDING CHALLENGE…";
    try {
      const { data, error } = await client.rpc("create_dls_challenge", {
        p_opponent_player_id: opponent,
        p_stake_amount: stake,
        p_scheduled_at: scheduled.toISOString(),
        p_rules: document.getElementById("rules").value.trim() || null
      });
      if (error) throw error;
      showMessage("DLS challenge sent. The other player has been notified. No stake is moved until they accept; acceptance reserves the same amount from both game balances.", false);
      form.reset();
      await load();
    } catch (error) {
      showMessage(error.message || "Could not create the DLS challenge.", true);
    } finally {
      busy = false;
      submitButton.disabled = false;
      submitButton.textContent = "CREATE CHALLENGE";
    }
  });

  tabs.forEach(tab => {
    tab.addEventListener("click", () => {
      activeTab = tab.dataset.tab;
      tabs.forEach(item => {
        item.classList.toggle("active", item === tab);
        item.setAttribute("aria-pressed", String(item === tab));
      });
      render();
    });
  });

  opponentInput.addEventListener("input", function () {
    this.value = this.value.replace(/\D/g, "").slice(0, 6);
  });

  const minTime = new Date(Date.now() + 3 * 60000);
  minTime.setMinutes(minTime.getMinutes() - minTime.getTimezoneOffset());
  scheduleInput.min = minTime.toISOString().slice(0, 16);

  load().catch(error => {
    console.error("DLS challenge load failed:", error);
    empty(error.message || "Could not load DLS challenges. Please refresh.");
  });
  window.setInterval(() => load().catch(error => console.error(error)), 12000);
})();
