"use strict";
(() => {
  const db = window.igeeSupabase;
  const list = document.getElementById("messages");
  const form = document.getElementById("worldChatForm");
  const input = document.getElementById("worldChatMessage");
  const send = form?.querySelector('button[type="submit"]');
  const status = document.querySelector(".online-status");
  if (!db || !list || !form || !input || !send) return;

  let userId = null;
  let channel = null;
  let sending = false;
  let frozen = false;
  let loading = false;

  function showNotice(message, isError = false) {
    status.textContent = message;
    status.style.color = isError ? "#ffb4bd" : "#a5a5c2";
  }

  function renderMessage(row) {
    const item = document.createElement("article");
    item.className = "message" + (row.sender_id === userId ? " mine" : "");
    const nickname = row.profiles?.nickname || "IGEE ARENA Player";
    const name = document.createElement("div");
    name.className = "message-name";
    name.textContent = nickname + (row.sender_id === userId ? " · YOU" : "");
    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.textContent = row.body;
    const time = document.createElement("div");
    time.className = "message-time";
    time.textContent = new Date(row.created_at).toLocaleString();
    item.append(name, bubble, time);
    return item;
  }

  async function loadMessages() {
    if (loading) return;
    loading = true;
    try {
      const { data, error } = await db
        .from("arena_world_messages")
        .select("id,sender_id,body,created_at,profiles(nickname)")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      const rows = (data || []).reverse();
      if (!rows.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "No messages yet. Be the first to welcome the IGEE ARENA community!";
        list.replaceChildren(empty);
      } else {
        list.replaceChildren(...rows.map(renderMessage));
      }
      list.scrollTop = list.scrollHeight;
      showNotice("Live community chat · " + rows.length + " recent messages");
    } catch (error) {
      console.error("World Chat load failed:", error);
      showNotice(error.message || "Could not load World Chat. Refresh and try again.", true);
    } finally {
      loading = false;
    }
  }

  async function start() {
    const { data, error } = await db.auth.getUser();
    if (error) throw error;
    if (!data?.user) {
      input.disabled = true;
      send.disabled = true;
      showNotice("Please sign in to join World Chat.", true);
      list.textContent = "Sign in to your IGEE ARENA account to view the community chat.";
      return;
    }
    userId = data.user.id;

    const access = await db.rpc("get_my_account_access");
    if (access.error) throw access.error;
    frozen = !!access.data?.[0]?.is_frozen;
    if (frozen) {
      input.disabled = true;
      send.disabled = true;
      const notice = document.createElement("div");
      notice.className = "backend-notice";
      notice.textContent = "FROZEN ACCOUNT — You may read World Chat, but sending messages is disabled while your account is frozen.";
      form.after(notice);
    }

    await loadMessages();
    channel = db
      .channel("igee-arena-world-chat")
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "arena_world_messages"
      }, () => loadMessages())
      .subscribe((state) => {
        if (state === "SUBSCRIBED") showNotice("Connected · World Chat updates live");
        if (state === "CHANNEL_ERROR" || state === "TIMED_OUT") {
          showNotice("Live connection interrupted. Refresh to reconnect.", true);
        }
      });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = input.value.trim();
    if (!body || sending || frozen || !userId) return;
    sending = true;
    send.disabled = true;
    input.disabled = true;
    try {
      const { error } = await db.from("arena_world_messages").insert({
        sender_id: userId,
        body
      });
      if (error) throw error;
      input.value = "";
      await loadMessages();
    } catch (error) {
      console.error("World Chat send failed:", error);
      showNotice(error.message || "Your message could not be sent.", true);
    } finally {
      sending = false;
      input.disabled = frozen;
      send.disabled = frozen;
      if (!frozen) input.focus();
    }
  });

  window.addEventListener("beforeunload", () => {
    if (channel) db.removeChannel(channel);
  });

  start().catch((error) => {
    console.error("World Chat startup failed:", error);
    showNotice(error.message || "World Chat could not start. Please refresh.", true);
    input.disabled = true;
    send.disabled = true;
  });
})();