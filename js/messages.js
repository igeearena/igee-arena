"use strict";
(function(){
 const db=window.igeeSupabase, convList=document.getElementById("conversationList"), msgList=document.getElementById("messageList"), title=document.getElementById("chatTitle"), form=document.getElementById("sendForm"), body=document.getElementById("messageBody"), send=document.getElementById("sendButton");
 if(!db)return;let me=null,activeId=null,activeFriend=null,busy=false,knownLatest=null;
 function el(t,c,s){const x=document.createElement(t);if(c)x.className=c;if(s!==undefined)x.textContent=s;return x}
 function empty(node,s){node.replaceChildren(el("div","empty",s))}
 async function loadConversations(){
  const {data,error}=await db.rpc("list_my_private_conversations");if(error)throw error;
  if(!data?.length){empty(convList,"No conversations yet. Open Friends and tap MESSAGE on a friend.");return}
  convList.replaceChildren();
  data.forEach(c=>{const b=el("button","conversation"+(c.conversation_id===activeId?" active":""),null);b.type="button";b.append(el("strong","",c.friend_nickname),el("small","",c.last_message||"Start a conversation"));b.addEventListener("click",()=>openConversation(c.conversation_id,c.friend_id,c.friend_nickname));convList.append(b)});
 }
 async function openConversation(id,friendId,nickname){
  activeId=id;activeFriend=friendId;knownLatest=null;title.textContent=nickname;body.disabled=false;send.disabled=false;
  await loadConversations();await loadMessages();
 }
 async function loadMessages(){
  if(!activeId)return;
  const {data,error}=await db.from("arena_private_messages").select("id,sender_id,body,created_at").eq("conversation_id",activeId).order("created_at",{ascending:true}).limit(200);
  if(error)throw error;
  const latest=data?.length?data[data.length-1].id:null;
  if(latest===knownLatest)return;
  knownLatest=latest;msgList.replaceChildren();
  if(!data?.length){empty(msgList,"Say hello and start the conversation.");return}
  data.forEach(m=>{const b=el("div","bubble"+(m.sender_id===me?" mine":""),m.body);b.append(el("small","",new Date(m.created_at).toLocaleString()));msgList.append(b)});
  msgList.scrollTop=msgList.scrollHeight;
  await db.rpc("mark_private_messages_read",{p_conversation_id:activeId});
 }
 async function sendMessage(e){
  e.preventDefault();if(busy||!activeId)return;const value=body.value.trim();if(!value)return;
  busy=true;send.disabled=true;
  try{const {error}=await db.rpc("send_private_message",{p_conversation_id:activeId,p_body:value});if(error)throw error;body.value="";knownLatest=null;await loadMessages();await loadConversations()}
  catch(err){alert(err.message||"Message could not be sent.")}
  finally{busy=false;send.disabled=false;body.focus()}
 }
 form.addEventListener("submit",sendMessage);
 (async()=>{
  const {data,error}=await db.auth.getUser();if(error)throw error;if(!data.user){empty(convList,"Sign in to view private messages.");return}me=data.user.id;
  const target=new URLSearchParams(location.search).get("user_id");
  if(target){const {data:id,error:e}=await db.rpc("get_or_create_private_conversation",{p_friend_id:target});if(e)throw e;const {data:items,error:le}=await db.rpc("list_my_private_conversations");if(le)throw le;const item=(items||[]).find(x=>x.friend_id===target);await openConversation(id,target,item?.friend_nickname||"Friend")}
  else await loadConversations();
  setInterval(async()=>{try{await loadConversations();await loadMessages()}catch(e){console.warn(e)}},4000);
 })().catch(e=>{console.error(e);empty(convList,e.message||"Unable to load conversations.")});
})();