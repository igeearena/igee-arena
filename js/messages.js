"use strict";
(function(){
 const db=window.igeeSupabase,convList=document.getElementById("conversationList"),playerSearch=document.getElementById("playerSearch"),playerSearchResults=document.getElementById("playerSearchResults"),msgList=document.getElementById("messageList"),title=document.getElementById("chatTitle"),form=document.getElementById("sendForm"),body=document.getElementById("messageBody"),send=document.getElementById("sendButton");
 const replyPreview=document.getElementById("replyPreview"),replyPreviewLabel=document.getElementById("replyPreviewLabel"),replyPreviewText=document.getElementById("replyPreviewText"),cancelReply=document.getElementById("cancelReply");
 if(!db){if(convList)convList.textContent="Chat connection is unavailable. Please refresh.";return}
 let me=null,activeId=null,activeFriend=null,busy=false,knownLatest=undefined,frozen=false,privateChannel=null,presenceChannel=null,replyTarget=null;
 let conversations=[],profileMap=new Map(),onlineIds=new Set(),messageRows=new Map();
 const AVATAR_BUCKET="profile-photos";
 const timeout=(promise,label)=>Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error(label+" timed out. Please refresh and try again.")),10000))]);
 function el(t,c,s){const x=document.createElement(t);if(c)x.className=c;if(s!==undefined)x.textContent=s;return x}
 function empty(node,s){node.replaceChildren(el("div","empty",s))}
 function showError(message){const n=el("p","messages-note",message);n.style.color="#ffb4bd";title.after(n);setTimeout(()=>n.remove(),8000)}
 async function signedAvatar(path){if(!path)return null;if(/^https?:\/\//i.test(path))return path;const {data,error}=await db.storage.from(AVATAR_BUCKET).createSignedUrl(path,1800);if(error)throw error;return data?.signedUrl||null}
 function presenceSnapshot(){const state=presenceChannel?.presenceState?.()||{};const ids=new Set();Object.values(state).flat().forEach(p=>{if(p?.user_id)ids.add(p.user_id)});onlineIds=ids}
 function dot(isOnline){const d=el("span","presence-dot "+(isOnline?"online":"offline"));d.setAttribute("aria-label",isOnline?"Online":"Offline");d.title=isOnline?"Online":"Offline";return d}
 function avatar(path,name,isOnline,large=false){const wrap=el("span","conversation-avatar"+(large?" large":""));wrap.append(el("span","avatar-fallback",(name||"P").trim().charAt(0).toUpperCase()||"P"),dot(isOnline));if(path)signedAvatar(path).then(url=>{if(url){const img=document.createElement("img");img.src=url;img.alt=(name||"Friend")+" profile picture";wrap.insertBefore(img,wrap.firstChild);wrap.querySelector(".avatar-fallback")?.remove()}}).catch(e=>console.warn("Avatar load:",e));return wrap}
 function renderChatHeader(p){title.replaceChildren();if(!activeFriend){title.classList.remove("chat-head-profile");title.textContent="SELECT A PLAYER TO START CHATTING";return}title.classList.add("chat-head-profile");title.append(avatar(p.avatar_path,p.nickname||"Friend",onlineIds.has(activeFriend),true));const info=el("span","chat-friend-info");info.append(el("strong","",p.nickname||"IGEE ARENA Friend"),dot(onlineIds.has(activeFriend)));title.append(info)}
 function renderConversationList(){if(!conversations.length){empty(convList,"No conversations yet. Search for any player above or open their profile and tap CHAT PLAYER to start.");return}convList.replaceChildren();conversations.forEach(c=>{const p=profileMap.get(c.friend_id)||{};const b=el("button","conversation"+(c.conversation_id===activeId?" active":""));b.type="button";b.append(avatar(p.avatar_path,c.friend_nickname,onlineIds.has(c.friend_id)));const info=el("span","conversation-copy");info.append(el("strong","",c.friend_nickname||"IGEE ARENA Friend"),el("small","",c.last_message||"Start a conversation"));b.append(info);b.addEventListener("click",()=>openConversation(c.conversation_id,c.friend_id,c.friend_nickname));convList.append(b)})}

 async function searchPlayers(){
  const query=(playerSearch?.value||"").trim();
  if(!playerSearchResults)return;
  if(query.length<3){playerSearchResults.replaceChildren();return}
  playerSearchResults.replaceChildren(el("div","messages-note","Searching players…"));
  try{
   const {data,error}=await timeout(db.rpc("search_arena_players",{p_search:query}),"Searching players");
   if(error)throw error;
   playerSearchResults.replaceChildren();
   if(!data?.length){playerSearchResults.append(el("div","messages-note","No players found."));return}
   data.forEach(player=>{
    const button=el("button","conversation");
    button.type="button";
    button.append(avatar(null,player.nickname,false));
    const copy=el("span","conversation-copy");
    copy.append(el("strong","",player.nickname||"IGEE Player"),el("small","","PLAYER ID: "+(player.player_code||"Unavailable")+" · SEND PRIVATE MESSAGE"));
    button.append(copy);
    button.addEventListener("click",async()=>{
     if(frozen){showError("Your account is frozen. You can read existing messages but cannot start a new conversation.");return}
     button.disabled=true;
     try{
      const {data:id,error:openError}=await timeout(db.rpc("get_or_create_private_conversation",{p_friend_id:player.player_uuid}),"Opening conversation");
      if(openError)throw openError;
      if(!id)throw new Error("Could not open this conversation.");
      playerSearchResults.replaceChildren();
      playerSearch.value="";
      await openConversation(id,player.player_uuid,player.nickname);
      await loadConversations();
     }catch(error){showError(error.message||"Could not open this conversation.");button.disabled=false}
    });
    playerSearchResults.append(button);
   });
  }catch(error){playerSearchResults.replaceChildren(el("div","messages-note",error.message||"Player search is unavailable."))}
 }
 let playerSearchTimer=null;
 playerSearch?.addEventListener("input",()=>{
  clearTimeout(playerSearchTimer);
  playerSearchTimer=setTimeout(searchPlayers,250);
 });

 async function loadProfiles(ids){const unique=[...new Set(ids.filter(Boolean))];if(!unique.length)return;const {data,error}=await timeout(db.rpc("get_world_chat_profiles",{p_player_ids:unique}),"Loading friend profiles");if(error)throw error;(data||[]).forEach(p=>profileMap.set(p.profile_id,p))}
 async function loadConversations(){const {data,error}=await timeout(db.rpc("list_my_private_conversations"),"Loading conversations");if(error)throw error;conversations=data||[];renderConversationList();loadProfiles(conversations.map(c=>c.friend_id)).then(()=>{renderConversationList();if(activeFriend)renderChatHeader(profileMap.get(activeFriend)||{nickname:conversations.find(c=>c.friend_id===activeFriend)?.friend_nickname})}).catch(e=>console.warn("Friend profile details unavailable:",e))}
 function setReply(row){replyTarget=row||null;if(!replyTarget){replyPreview?.classList.remove("visible");if(replyPreviewText)replyPreviewText.textContent="";return}const sender=row.sender_id===me?"YOUR MESSAGE":(profileMap.get(row.sender_id)?.nickname||"FRIEND");replyPreviewLabel.textContent="REPLYING TO "+sender;replyPreviewText.textContent=row.body||"Message";replyPreview.classList.add("visible");body.focus()}
 cancelReply?.addEventListener("click",()=>setReply(null));
 function renderMessages(rows){messageRows=new Map(rows.map(r=>[r.id,r]));msgList.replaceChildren();if(!rows.length){empty(msgList,"No messages in this conversation yet. Write your first message below.");return}
 rows.forEach(m=>{const b=el("div","bubble"+(m.sender_id===me?" mine":""));b.dataset.messageId=m.id;if(m.reply_to_id){const parent=messageRows.get(m.reply_to_id);const quote=el("button","reply-quote","↪ "+(parent?(parent.sender_id===me?"You":(profileMap.get(parent.sender_id)?.nickname||"Friend")):"Message")+": "+(parent?.body||"Original message"));quote.type="button";quote.addEventListener("click",()=>{const target=msgList.querySelector('[data-message-id="'+m.reply_to_id+'"]');if(target){target.scrollIntoView({behavior:"smooth",block:"center"});target.classList.add("swipe-reply");setTimeout(()=>target.classList.remove("swipe-reply"),650)}});b.append(quote)}b.append(el("span","bubble-text",m.body),el("small","",new Date(m.created_at).toLocaleString()));msgList.append(b)});msgList.scrollTop=msgList.scrollHeight}
 async function openConversation(id,friendId,nickname){if(privateChannel){await db.removeChannel(privateChannel);privateChannel=null}activeId=id;activeFriend=friendId;knownLatest=undefined;setReply(null);renderChatHeader(profileMap.get(friendId)||{nickname});body.disabled=frozen;send.disabled=frozen;renderConversationList();await loadMessages();privateChannel=db.channel("private-chat:"+id).on("postgres_changes",{event:"INSERT",schema:"public",table:"arena_private_messages",filter:"conversation_id=eq."+id},()=>{if(activeId===id)loadMessages().catch(e=>showError(e.message))}).subscribe()}
 async function loadMessages(){if(!activeId)return;const {data,error}=await timeout(db.from("arena_private_messages").select("id,sender_id,body,created_at,reply_to_id").eq("conversation_id",activeId).order("created_at",{ascending:true}).limit(200),"Loading messages");if(error)throw error;const rows=data||[];const ids=[...new Set(rows.map(r=>r.sender_id).filter(id=>id!==me))];if(ids.length)await loadProfiles(ids);const latest=rows.length?rows[rows.length-1].id:null;if(latest===knownLatest&&rows.length===messageRows.size)return;knownLatest=latest;renderMessages(rows);await db.rpc("mark_private_messages_read",{p_conversation_id:activeId})}
 async function sendMessage(e){e.preventDefault();if(frozen){showError("Your account is frozen. You can read messages but cannot reply.");return}if(busy||!activeId){showError("Open a player conversation before sending a message.");return}const value=body.value.trim();if(!value)return;busy=true;send.disabled=true;try{const {error}=await timeout(db.rpc("send_private_message_reply",{p_conversation_id:activeId,p_body:value,p_reply_to_id:replyTarget?.id||null}),"Sending message");if(error)throw error;body.value="";setReply(null);knownLatest=null;await loadMessages();await loadConversations()}catch(err){showError(err.message||"Message could not be sent.")}finally{busy=false;send.disabled=frozen;body.focus()}}
 function updatePresenceUI(){presenceSnapshot();renderConversationList();if(activeFriend)renderChatHeader(profileMap.get(activeFriend)||{nickname:conversations.find(c=>c.friend_id===activeFriend)?.friend_nickname})}
 function startPresence(){presenceChannel=db.channel("igee-arena-online-presence",{config:{presence:{key:me}}});presenceChannel.on("presence",{event:"sync"},updatePresenceUI).on("presence",{event:"join"},updatePresenceUI).on("presence",{event:"leave"},updatePresenceUI);presenceChannel.subscribe(async status=>{if(status==="SUBSCRIBED"){try{await presenceChannel.track({user_id:me,online_at:new Date().toISOString()});updatePresenceUI()}catch(e){console.warn("Presence unavailable:",e)}}})}
 let swipeStart=null;msgList.addEventListener("pointerdown",event=>{const bubble=event.target.closest(".bubble");if(!bubble||event.target.closest("button"))return;swipeStart={id:bubble.dataset.messageId,x:event.clientX,y:event.clientY};bubble.classList.add("swiping")});
 msgList.addEventListener("pointerup",event=>{if(!swipeStart)return;const dx=event.clientX-swipeStart.x,dy=event.clientY-swipeStart.y;const bubble=msgList.querySelector('[data-message-id="'+swipeStart.id+'"]');bubble?.classList.remove("swiping");if(dx>58&&dx>Math.abs(dy)*1.25){const row=messageRows.get(swipeStart.id);if(row){bubble?.classList.add("swipe-reply");setTimeout(()=>bubble?.classList.remove("swipe-reply"),220);setReply(row)}}swipeStart=null});
 msgList.addEventListener("pointercancel",()=>{swipeStart=null;msgList.querySelectorAll(".swiping").forEach(n=>n.classList.remove("swiping"))});
 form.addEventListener("submit",sendMessage);
 (async()=>{try{const {data:{user},error}=await timeout(db.auth.getUser(),"Checking sign-in");if(error)throw error;if(!user){empty(convList,"Please sign in to use Private Messages.");body.disabled=true;send.disabled=true;return}me=user.id;const {data:access,error:accessError}=await timeout(db.rpc("get_my_account_access"),"Checking account status");if(accessError)throw accessError;frozen=!!access?.[0]?.is_frozen;if(frozen){body.disabled=true;send.disabled=true;form.after(el("p","messages-note","Your account is frozen. You may read existing private conversations, but cannot start a conversation or send replies."))}else{body.disabled=false;send.disabled=false}startPresence();const target=new URLSearchParams(location.search).get("user_id");if(target&&!frozen){const {data:id,error:e}=await timeout(db.rpc("get_or_create_private_conversation",{p_friend_id:target}),"Opening this friend's chat");if(e)throw e;if(!id)throw new Error("Could not open this conversation. Check that this player profile is available.");await openConversation(id,target,"IGEE ARENA Friend");try{await loadConversations()}catch(listError){console.warn("Conversation list refresh:",listError)}}else{if(target&&frozen)title.textContent="FROZEN ACCOUNT — EXISTING CHATS ONLY";await loadConversations()}setInterval(()=>loadConversations().catch(e=>console.warn(e)),30000)}catch(e){console.error("Private Messages:",e);empty(convList,e.message||"Private messages could not load.");showError(e.message||"Please refresh and try again.")}})();
 window.addEventListener("beforeunload",()=>{if(privateChannel)db.removeChannel(privateChannel);if(presenceChannel)db.removeChannel(presenceChannel)});
})();