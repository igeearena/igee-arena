"use strict";
(function(){
 const db=window.igeeSupabase, search=document.getElementById("playerSearch"), results=document.getElementById("searchResults"), requests=document.getElementById("requestsList"), friends=document.getElementById("friendsList"), msg=document.getElementById("friendMessage");
 if(!db)return;let me=null,busy=false;
 function el(t,c,s){const x=document.createElement(t);if(c)x.className=c;if(s!==undefined)x.textContent=s;return x}
 function message(s,err){msg.style.display="block";msg.textContent=s;msg.classList.toggle("error",!!err)}
 function empty(node,s){node.replaceChildren(el("div","empty",s))}
 function playerRow(p,kind){
  const row=el("article","person"),av=el("div","avatar",(p.nickname||"P").charAt(0).toUpperCase()),info=el("div","info");
  info.append(el("strong","",p.nickname||"IGEE Player"),el("small","", "PLAYER ID: "+(p.player_code||p.player_id||"—")));
  row.append(av,info);
  if(kind==="search"){const b=el("button","btn primary","ADD FRIEND");b.addEventListener("click",async()=>{b.disabled=true;try{const {error}=await db.rpc("send_friend_request",{p_recipient_id:p.player_uuid});if(error)throw error;message("Friend request sent to "+p.nickname+".",false);b.textContent="REQUEST SENT";await loadRequests()}catch(e){message(e.message||"Could not send request.",true);b.disabled=false}});row.append(b)}
  if(kind==="request"){const actions=el("div","actions");if(p.direction==="incoming"){const a=el("button","btn primary","ACCEPT"),d=el("button","btn","DECLINE");a.addEventListener("click",()=>respond(p.request_id,true,a));d.addEventListener("click",()=>respond(p.request_id,false,d));actions.append(a,d)}else actions.append(el("small","muted","Request sent"));row.append(actions)}
  if(kind==="friend"){const status=p.presence_status||"offline";const online=el("span","presence");online.append(el("i","dot"+(status==="offline"?" off":"")),document.createTextNode(status==="in_game"?"IN GAME"+(p.current_game?" · "+p.current_game:""):status.toUpperCase()));row.append(online);const challenge=el("a","btn primary","CHALLENGE");challenge.href="challenges.html?friend_id="+encodeURIComponent(p.friend_id);row.append(challenge)}
  return row;
 }
 async function respond(id,accept,b){b.disabled=true;try{const {error}=await db.rpc("respond_friend_request",{p_request_id:id,p_accept:accept});if(error)throw error;message(accept?"Friend request accepted.":"Friend request declined.",false);await loadRequests();await loadFriends()}catch(e){message(e.message||"Could not update request.",true);b.disabled=false}}
 async function searchPlayers(){const q=search.value.trim();if(q.length<3){empty(results,"Enter at least 3 characters. Use an exact Player ID or nickname.");return}empty(results,"Searching…");try{const {data,error}=await db.rpc("search_arena_players",{p_search:q});if(error)throw error;if(!data?.length){empty(results,"No matching players found.");return}results.replaceChildren(...data.map(p=>playerRow(p,"search")))}catch(e){empty(results,e.message||"Player search failed.")}}
 async function loadRequests(){const {data,error}=await db.rpc("get_my_friend_requests");if(error)throw error;if(!data?.length){empty(requests,"No pending friend requests.");return}requests.replaceChildren(...data.map(p=>playerRow(p,"request")))}
 async function loadFriends(){const {data,error}=await db.rpc("get_my_friends");if(error)throw error;if(!data?.length){empty(friends,"You have no friends yet. Search for a player to get started.");return}friends.replaceChildren(...data.map(p=>playerRow(p,"friend")))}
 async function presence(status){try{await db.rpc("set_my_presence",{p_status:status,p_current_game:null})}catch(e){console.warn("Presence update failed",e)}}
 document.getElementById("searchPlayers").addEventListener("click",searchPlayers);search.addEventListener("keydown",e=>{if(e.key==="Enter")searchPlayers()});
 (async()=>{const {data,error}=await db.auth.getUser();if(error)throw error;if(!data.user){empty(friends,"Sign in to use Friends.");return}me=data.user.id;await presence("online");await Promise.all([loadRequests(),loadFriends()]);setInterval(()=>{if(!document.hidden){presence("online");loadFriends().catch(console.error)}},45000);document.addEventListener("visibilitychange",()=>presence(document.hidden?"away":"online"));window.addEventListener("beforeunload",()=>{presence("offline")})})().catch(e=>{message(e.message||"Could not load Friends.",true)});
})();