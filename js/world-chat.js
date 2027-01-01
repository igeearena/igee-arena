"use strict";
(() => {
  const db = window.igeeSupabase;
  const list = document.getElementById("messages");
  const form = document.getElementById("worldChatForm");
  const input = document.getElementById("worldChatMessage");
  const send = form?.querySelector('button[type="submit"]');
  const status = document.querySelector(".online-status");
  const replyPreview = document.getElementById("replyPreview");
  const replyPreviewName = document.getElementById("replyPreviewName");
  const replyPreviewText = document.getElementById("replyPreviewText");
  const cancelReply = document.getElementById("cancelReply");
  if (!db || !list || !form || !input || !send) return;

  const AVATAR_BUCKET = "profile-photos";
  let userId = null, channel = null, sending = false, frozen = false, loading = false, reloadQueued = false;
  let replyTarget = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function showNotice(message, isError = false) {
    status.textContent = message;
    status.style.color = isError ? "#ffb4bd" : "#a5a5c2";
  }
  function setReply(row) {
    replyTarget = row || null;
    if (!replyTarget) {
      replyPreview.classList.remove("visible");
      replyPreviewName.textContent = "REPLYING TO";
      replyPreviewText.textContent = "";
      return;
    }
    replyPreviewName.textContent = "REPLYING TO " + (row.profiles?.nickname || "PLAYER");
    replyPreviewText.textContent = row.body || "";
    replyPreview.classList.add("visible");
    input.focus();
  }
  cancelReply?.addEventListener("click", () => setReply(null));

  async function signedAvatar(path) {
    if (!path) return null;
    if (/^https?:\/\//i.test(path)) return path;
    const { data, error } = await db.storage.from(AVATAR_BUCKET).createSignedUrl(path, 1800);
    if (error) { console.warn("World Chat avatar unavailable:", error); return null; }
    return data?.signedUrl || null;
  }

  function profileLink(profileId, label, className) {
    const link = el("a", className, label);
    link.href = "profile.html?player_id=" + encodeURIComponent(profileId);
    link.addEventListener("click", event => event.stopPropagation());
    return link;
  }

  function renderMessage(row, reactions, avatarUrl, parentRow) {
    const item = el("article", "message" + (row.sender_id === userId ? " mine" : ""));
    item.dataset.messageId = row.id;
    const avatar = el("span", "message-avatar");
    if (avatarUrl) {
      const image = document.createElement("img");
      image.src = avatarUrl;
      image.alt = (row.profiles?.nickname || "Player") + " profile picture";
      avatar.append(image);
    } else avatar.textContent = (row.profiles?.nickname || "P").charAt(0).toUpperCase();
    avatar.style.cursor = "pointer";
    avatar.addEventListener("click", () => { location.href = "profile.html?player_id=" + encodeURIComponent(row.sender_id); });
    const name = profileLink(row.sender_id, (row.profiles?.nickname || "Player") + (row.sender_id === userId ? " · YOU" : ""), "message-name");
    const head = el("div", "message-head");
    head.append(name);
    const content = el("div", "message-content");
    content.append(head);
    if (row.reply_to_id) {
      const quote = el("button", "reply-to", "↪ " + (parentRow?.profiles?.nickname || "Reply") + ": " + (parentRow?.body || "Original message"));
      quote.type = "button";
      quote.addEventListener("click", () => {
        const target = list.querySelector('[data-message-id="' + row.reply_to_id + '"]');
        if (target) { target.scrollIntoView({behavior:"smooth",block:"center"}); target.classList.add("swipe-reply"); setTimeout(()=>target.classList.remove("swipe-reply"),700); }
      });
      content.append(quote);
    }
    const bubble = el("div", "message-bubble");
    const urlPattern = /(https?:\\/\\/[^\\s]+)/g;
    String(row.body || "").split(urlPattern).forEach(part => {
      if (/^https?:\\/\\//i.test(part)) {
        const link = document.createElement("a");
        link.href = part;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = part;
        link.style.color = "#b9a0ff";
        link.style.textDecoration = "underline";
        bubble.append(link);
      } else {
        bubble.append(document.createTextNode(part));
      }
    });
    const time = el("div", "message-time", new Date(row.created_at).toLocaleString());
    content.append(bubble, time);

    const reactionBar = el("div", "message-reactions");
    const ownReaction = reactions.find(r => r.message_id === row.id && r.viewer_reacted)?.reaction;
    ["👍", "👎", "❤️"].forEach(emoji => {
      const count = Number(reactions.find(r => r.message_id === row.id && r.reaction === emoji)?.reaction_count || 0);
      const button = el("button", "reaction-btn" + (ownReaction === emoji ? " active" : ""), emoji + " " + count);
      button.type = "button";
      button.disabled = frozen;
      button.setAttribute("aria-label", emoji + " " + count);
      button.addEventListener("click", () => toggleReaction(row.id, emoji, ownReaction));
      reactionBar.append(button);
    });
    const reply = el("button", "reply-action", "↩ Reply");
    reply.type = "button";
    reply.addEventListener("click", () => setReply(row));
    content.append(reactionBar, reply);
    item.append(avatar, content);
    return item;
  }

  async function toggleReaction(messageId, emoji, current) {
    if (frozen || !userId) return;
    try {
      if (current === emoji) {
        const { error } = await db.from("arena_world_message_reactions").delete()
          .eq("message_id", messageId).eq("user_id", userId);
        if (error) throw error;
      } else {
        const { error } = await db.from("arena_world_message_reactions").upsert({
          message_id: messageId, user_id: userId, reaction: emoji, updated_at: new Date().toISOString()
        }, { onConflict: "message_id,user_id" });
        if (error) throw error;
      }
      await loadMessages();
    } catch (error) {
      console.error("World Chat reaction failed:", error);
      showNotice(error.message || "Could not save your reaction.", true);
    }
  }

  async function loadMessages() {
    if (loading) { reloadQueued = true; return; }
    loading = true;
    try {
      const { data, error } = await db.from("arena_world_messages")
        .select("id,sender_id,body,created_at,reply_to_id")
        .order("created_at", { ascending: false }).limit(100);
      if (error) throw error;
      const rows = (data || []).reverse();
      if (!rows.length) {
        list.replaceChildren(el("div", "empty", "No messages yet. Be the first to welcome the IGEE ARENA community!"));
        showNotice("Connected · World Chat is ready");
        return;
      }
      const ids = rows.map(row => row.id);
      const replyIds = [...new Set(rows.map(row => row.reply_to_id).filter(Boolean))];
      const [reactionResult, replyResult] = await Promise.all([
        db.rpc("get_world_chat_reaction_stats", {p_message_ids: ids}),
        replyIds.length
          ? db.from("arena_world_messages").select("id,sender_id,body").in("id", replyIds)
          : Promise.resolve({data:[],error:null})
      ]);
      if (reactionResult.error) throw reactionResult.error;
      if (replyResult.error) throw replyResult.error;
      const reactions = reactionResult.data || [];
      const parentRows = replyResult.data || [];
      const playerIds = [...new Set([...rows.map(row => row.sender_id), ...parentRows.map(row => row.sender_id)])];
      const profileResult = await db.rpc("get_world_chat_profiles", {p_player_ids: playerIds});
      if (profileResult.error) throw profileResult.error;
      const profileMap = new Map((profileResult.data || []).map(profile => [profile.profile_id, profile]));
      rows.forEach(row => { row.profiles = profileMap.get(row.sender_id) || null; });
      const parents = new Map(parentRows.map(row => {
        row.profiles = profileMap.get(row.sender_id) || null;
        return [row.id,row];
      }));
      window.__igeeWorldMessages = new Map(rows.map(row => [row.id, row]));
      const avatarPaths = [...new Set(rows.map(row => row.profiles?.avatar_path).filter(Boolean))];
      const avatarPairs = await Promise.all(avatarPaths.map(async path => [path, await signedAvatar(path)]));
      const avatarMap = new Map(avatarPairs);
      const rendered = rows.map(row => renderMessage(
        row, reactions, avatarMap.get(row.profiles?.avatar_path) || null, parents.get(row.reply_to_id)
      ));
      list.replaceChildren(...rendered);
      list.scrollTop = list.scrollHeight;
      showNotice("Live community chat · " + rows.length + " recent messages");
    } catch (error) {
      console.error("World Chat load failed:", error);
      showNotice(error.message || "Could not load World Chat. Refresh and try again.", true);
      if (!list.children.length) list.textContent = "World Chat could not load. Please refresh.";
    } finally {
      loading = false;
      if (reloadQueued) {
        reloadQueued = false;
        loadMessages();
      }
    }
  }

  let swipeStart = null;
  list.addEventListener("pointerdown", event => {
    const message = event.target.closest(".message");
    if (!message || event.target.closest("a,button")) return;
    swipeStart = { id: message.dataset.messageId, x: event.clientX, y: event.clientY };
  });
  list.addEventListener("pointerup", event => {
    if (!swipeStart) return;
    const dx = event.clientX - swipeStart.x, dy = event.clientY - swipeStart.y;
    if (dx > 58 && dx > Math.abs(dy) * 1.25) {
      const row = window.__igeeWorldMessages?.get(swipeStart.id);
      if (row) {
        const target = list.querySelector('[data-message-id="' + swipeStart.id + '"]');
        target?.classList.add("swipe-reply");
        setTimeout(() => target?.classList.remove("swipe-reply"), 220);
        setReply(row);
      }
    }
    swipeStart = null;
  });
  list.addEventListener("pointercancel", () => { swipeStart = null; });

  async function start() {
    const { data, error } = await db.auth.getUser();
    if (error) throw error;
    if (!data?.user) {
      input.disabled = true; send.disabled = true;
      showNotice("Please sign in to join World Chat.", true);
      list.textContent = "Sign in to your IGEE ARENA account to view the community chat.";
      return;
    }
    userId = data.user.id;
    const access = await db.rpc("get_my_account_access");
    if (access.error) throw access.error;
    frozen = !!access.data?.[0]?.is_frozen;
    if (frozen) {
      input.disabled = true; send.disabled = true;
      const notice = el("div","backend-notice","FROZEN ACCOUNT — You may read World Chat, but sending messages and reactions are disabled.");
      form.after(notice);
    }
    await loadMessages();
    channel = db.channel("igee-arena-world-chat")
      .on("postgres_changes", {event:"*",schema:"public",table:"arena_world_messages"}, () => loadMessages())
      .subscribe(state => {
        if (state === "SUBSCRIBED") showNotice("Connected · World Chat updates live");
        if (state === "CHANNEL_ERROR" || state === "TIMED_OUT") showNotice("Live connection interrupted. Refresh to reconnect.", true);
      });
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const body = input.value.trim();
    if (!body || sending || frozen || !userId) return;
    sending = true; send.disabled = true; input.disabled = true;
    try {
      const payload = {sender_id:userId,body};
      if (replyTarget) payload.reply_to_id = replyTarget.id;
      const {error} = await db.from("arena_world_messages").insert(payload);
      if (error) throw error;
      input.value = "";
      setReply(null);
      await loadMessages();
    } catch (error) {
      console.error("World Chat send failed:", error);
      showNotice(error.message || "Your message could not be sent.", true);
    } finally {
      sending = false; input.disabled = frozen; send.disabled = frozen;
      if (!frozen) input.focus();
    }
  });

  window.addEventListener("beforeunload", () => { if (channel) db.removeChannel(channel); });
  start().catch(error => {
    console.error("World Chat startup failed:", error);
    showNotice(error.message || "World Chat could not start. Please refresh.", true);
    input.disabled = true; send.disabled = true;
  });
})();