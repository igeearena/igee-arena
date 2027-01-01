"use strict";

(function () {
  const client = window.igeeSupabase;
  const button = document.getElementById("notificationsButton");
  const panel = document.getElementById("notificationPanel");
  const list = document.getElementById("notificationList");
  const count = document.getElementById("notificationCount");
  if (!client || !button || !panel || !list || !count) return;

  let currentUserId = null;
  let loading = false;
  let refreshHandle = null;

  function setUnread(value) {
    count.textContent = value > 99 ? "99+" : String(value);
    count.hidden = value < 1;
    button.setAttribute("aria-label", value
      ? "Notifications, " + value + " unread"
      : "Notifications");
  }

  function showEmpty(message) {
    list.replaceChildren();
    const empty = document.createElement("p");
    empty.className = "notification-empty";
    empty.textContent = message;
    list.appendChild(empty);
  }

  function render(rows) {
    list.replaceChildren();
    const unread = rows.filter(row => !row.read_at).length;
    setUnread(unread);

    if (!rows.length) {
      showEmpty("You're all caught up. New match notifications will appear here.");
      return;
    }

    rows.forEach(row => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "notification-item" + (row.read_at ? "" : " unread");
      item.setAttribute("aria-label", row.title + ". " + row.body);

      const heading = document.createElement("strong");
      heading.textContent = row.title;
      const body = document.createElement("span");
      body.textContent = row.body;
      const time = document.createElement("small");
      time.textContent = new Date(row.created_at).toLocaleString();

      item.append(heading, body, time);
      item.addEventListener("click", async () => {
        if (row.match_id || row.challenge_id || row.public_challenge_id || row.notification_type === "friend_request" || row.notification_type === "friend_request_accepted" || row.notification_type === "arena_announcement" || row.notification_type === "arena_tournament") {
          const { error } = await client
            .from("player_notifications")
            .update({ read_at: new Date().toISOString() })
            .eq("id", row.id)
            .eq("recipient_id", currentUserId);
          if (error) {
            console.error("Could not mark notification as read:", error);
          }
          if (row.match_id && row.notification_type === "match_result_approved") {
            window.location.href = "winner-victory.html?match_id=" +
              encodeURIComponent(row.match_id);
          } else if (row.match_id) {
            window.location.href = "match-room.html?match_id=" +
              encodeURIComponent(row.match_id);
          } else if (row.challenge_id) {
            window.location.href = "challenges.html?challenge_id=" +
              encodeURIComponent(row.challenge_id);
          } else if (row.public_challenge_id) {
            window.location.href = "challenges.html?public_challenge_id=" +
              encodeURIComponent(row.public_challenge_id);
          } else if (row.notification_type === "friend_request" || row.notification_type === "friend_request_accepted") {
            window.location.href = "friends.html";
          } else if (row.notification_type === "arena_announcement" || row.notification_type === "arena_tournament") {
            window.location.href = "tournaments.html";
          }
        }
      });
      list.appendChild(item);
    });
  }

  async function loadNotifications() {
    if (loading) return;
    loading = true;
    try {
      const { data: authData, error: authError } = await client.auth.getUser();
      if (authError) throw authError;
      if (!authData.user) return;
      currentUserId = authData.user.id;

      const { data, error } = await client
        .from("player_notifications")
        .select("id,title,body,notification_type,match_id,challenge_id,public_challenge_id,created_at,read_at")
        .eq("recipient_id", currentUserId)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      render(data || []);
    } catch (error) {
      console.error("Notification loading error:", error);
      showEmpty("Notifications could not be loaded. Please refresh.");
    } finally {
      loading = false;
    }
  }

  const featureLink = document.getElementById("notificationsFeature");
  if (featureLink) {
    featureLink.addEventListener("click", event => {
      event.preventDefault();
      panel.hidden = false;
      button.setAttribute("aria-expanded", "true");
      loadNotifications();
      panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  button.addEventListener("click", () => {
    const willOpen = panel.hidden;
    panel.hidden = !willOpen;
    button.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) loadNotifications();
  });

  document.addEventListener("click", event => {
    if (!panel.hidden &&
        !panel.contains(event.target) &&
        !button.contains(event.target)) {
      panel.hidden = true;
      button.setAttribute("aria-expanded", "false");
    }
  });

  loadNotifications();
  refreshHandle = window.setInterval(loadNotifications, 15000);
  window.addEventListener("beforeunload", () => {
    if (refreshHandle) window.clearInterval(refreshHandle);
  });
})();
