"use strict";
(function(){
 const client=window.igeeSupabase;
 const list=document.getElementById("challengeList");
 const form=document.getElementById("createChallengeForm");
 const search=document.getElementById("matchSearch");
 const searchButton=document.getElementById("searchButton");
 const gameFilter=document.getElementById("gameFilter");
 const createButton=document.getElementById("createButton");
 const message=document.getElementById("createMessage");
 const tabs=[...document.querySelectorAll(".tab")];
 if(!client||!list||!form)return;
 let userId=null,visibilityFilter="all",busy=false,refreshTimer=null,currentSearchCode=null,simulatorAvailable=0;
 const invitedFriendId=new URLSearchParams(location.search).get("friend_id");
 if(invitedFriendId){document.getElementById("visibility").value="friends";document.getElementById("visibility").disabled=true;}
 function showMessage(text,error){message.style.display="block";message.textContent=text;message.classList.toggle("error",!!error)}
 function make(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
 function showEmpty(text){list.replaceChildren(make("div","empty",text))}
 const payoutPreview=document.getElementById("payoutPreview");
 const stakeInput=document.getElementById("createStake");
 function formatNaira(value){return "₦"+Number(value||0).toLocaleString("en-NG",{maximumFractionDigits:0})}
 async function loadSimulatorBalance(){const el=document.getElementById("simulatorAvailableBalance");if(!el)return;try{const {data,error}=await client.rpc("get_my_arena_simulator_balance");if(error)throw error;simulatorAvailable=Number(data&&data.available_balance||0);el.textContent=formatNaira(simulatorAvailable);el.title="Reserved: "+formatNaira(data&&data.reserved_balance||0);}catch(e){el.textContent="Unavailable";console.error("Could not load simulator balance",e)}}
 function updatePayoutPreview(){const stake=Number(stakeInput&&stakeInput.value||0);if(payoutPreview)payoutPreview.textContent=formatNaira(Number.isSafeInteger(stake)&&stake>0?Math.floor(stake*1.8):0)}
 if(stakeInput){stakeInput.addEventListener("input",updatePayoutPreview);document.querySelectorAll(".stake-preset").forEach(button=>button.addEventListener("click",()=>{stakeInput.value=button.dataset.stake;updatePayoutPreview()}))}
 document.querySelectorAll(".game-category").forEach(button=>button.addEventListener("click",()=>{gameFilter.value=button.dataset.game||"";document.querySelectorAll(".game-category").forEach(item=>item.classList.toggle("active",item===button));load().catch(e=>showEmpty(e.message))}));
 const categorySearch=document.getElementById("gameCategorySearch");
 if(categorySearch){categorySearch.addEventListener("input",()=>{const term=categorySearch.value.trim().toLowerCase();document.querySelectorAll("#gameCategoryStrip .game-category").forEach(button=>{const label=(button.textContent+" "+(button.dataset.game||"")).toLowerCase();button.hidden=!!term&&!label.includes(term)});});}

 function addMeta(parent,label,value){const box=make("div");box.append(make("small","",label),make("strong","",value));parent.append(box)}
 function render(rows){
   list.replaceChildren();
   const filtered=rows.filter(r=>visibilityFilter==="all"||r.visibility===visibilityFilter);
   if(!filtered.length){showEmpty("No open challenges found. You can publish one below or share a Match ID with a friend.");return}
   filtered.forEach(r=>{
     const card=make("article","challenge");
     const top=make("div","challenge-top");
     top.append(make("div","challenge-title",r.game_name),make("span","pill",Number(r.players_joined)===1?"1 PLAYER JOINED":"OPEN CHALLENGE"));
     const meta=make("div","meta");
     addMeta(meta,"MATCH ID",r.match_code);addMeta(meta,"ENTRY STAKE","₦"+Number(r.stake_amount).toLocaleString("en-NG"));
     addMeta(meta,"PLAYERS",String(r.players_joined)+ " / 2");addMeta(meta,"CREATED BY",r.creator_nickname||"IGEE ARENA");
     addMeta(meta,"WINNER PAYOUT","₦"+Math.floor(Number(r.stake_amount)*1.8).toLocaleString("en-NG"));
     if(Number(r.players_joined)===1){
       const waiting=make("p","challenge-waiting-note",
         String(r.game_name||"").toLowerCase().includes("dream league")
           ? "1 player has joined and secured their stake. The DLS Friend Match code will appear automatically when the second player joins and secures their stake."
           : "1 player has joined and secured their stake. The match room will become available when the second player joins and secures their stake.");
       waiting.setAttribute("role","status");
       card.append(top,meta,waiting);
     }
     const actions=make("div","challenge-actions");
     const copy=make("button","btn secondary","COPY MATCH ID");copy.type="button";copy.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(r.match_code);copy.textContent="COPIED"}catch(_){search.value=r.match_code;search.focus();search.select()}});
     actions.append(copy);
     const alreadyJoined=r.player_one_id===userId||r.player_two_id===userId;
     if(alreadyJoined){
       actions.append(make("span","muted",Number(r.players_joined)===2?"Both players joined — opening match room":"You joined — waiting for the second player to secure their stake"));
       const isCreator = r.creator_id === userId;
       const leave=make("button","btn secondary",isCreator?"CLOSE CHALLENGE":"LEAVE CHALLENGE");leave.type="button";
       leave.addEventListener("click",async()=>{
         const promptText = isCreator
           ? "Close this challenge? If nobody has joined, your reserved stake will be returned to your available game balance."
           : "Leave this open challenge? Your reserved stake will be returned to your available game balance.";
         if(!confirm(promptText))return;
         leave.disabled=true;leave.textContent=isCreator?"CLOSING…":"LEAVING…";
         try{
           const rpcName = isCreator ? "cancel_public_challenge" : "leave_public_challenge";
           const {data,error}=await client.rpc(rpcName,{p_challenge_id:r.challenge_id});
           if(error)throw error;
           if(data===false)throw new Error("The challenge could not be closed. Refresh and check its status.");
           alert(isCreator?"Challenge closed. Your reserved stake has been returned to your available game balance.":"You left the challenge and your stake reservation was released.");
           await loadSimulatorBalance();await load();
         }catch(e){alert(e.message||"Could not close challenge.");leave.disabled=false;leave.textContent=isCreator?"CLOSE CHALLENGE":"LEAVE CHALLENGE"}
       });
       actions.append(leave);
     }else{
       const join=make("button","btn","JOIN CHALLENGE");join.type="button";join.addEventListener("click",()=>joinChallenge(r.match_code,join,r));actions.append(join);
     }
     card.append(top,meta,actions);list.append(card);
   });
 }
 async function load(code){
   if(code!==undefined)currentSearchCode=code;
   if(!userId){showEmpty("Sign in to discover and join challenges.");return}
   list.replaceChildren(make("div","empty","Loading challenges…"));
   const args={p_game_name:gameFilter.value||null,p_match_code:currentSearchCode||null};
   const {data,error}=await client.rpc("list_public_challenges",args);
   if(error)throw error;
   render(data||[]);
 }
 async function joinChallenge(code,button,challenge){
   if(busy)return;
    let chosenStake=null;
    if(challenge&&challenge.creator_id===null&&Number(challenge.players_joined)===0){
      const suggested=String(Number(challenge.stake_amount));
      const answer=window.prompt("Set your stake for this IGEE ARENA challenge (₦1,000–₦50,000,000). The winner receives 90% of the combined stakes.",suggested);
      if(answer===null)return;
      chosenStake=Number(String(answer).replace(/[₦,\s]/g,""));
      if(!Number.isSafeInteger(chosenStake)||chosenStake<1000||chosenStake>50000000){alert("Enter a whole Naira amount between ₦1,000 and ₦50,000,000.");return;}
    }
    if(!confirm("Join challenge "+code+"? Your stake of "+(chosenStake?"₦"+chosenStake.toLocaleString("en-NG"):"the displayed amount")+" will be reserved from your available game balance."))return;
   busy=true;button.disabled=true;button.textContent="JOINING…";
   try{
     const {data,error}=await client.rpc("join_public_challenge",chosenStake===null?{p_match_code:code}:{p_match_code:code,p_stake_amount:chosenStake});
     if(error)throw error;
     if(data&&data.status==="filled"&&data.match_id){
       alert("Challenge joined. Both players are matched. Opening your game's private match room.");
       const {data:match,error:matchError}=await client.from("arena_matches").select("game_name").eq("id",data.match_id).maybeSingle();
       if(matchError)throw matchError;
       const game=String(match&&match.game_name||"").toLowerCase();
       const roomPage=game.includes("efootball")?"efootball-match-room.html":"dls-match-room.html";
       location.href=roomPage+"?match_id="+encodeURIComponent(data.match_id);return;
     }
     alert("You joined this challenge. Your Match ID is "+code+". The challenge is waiting for its second player.");
     await load();
   }catch(e){alert(e.message||"Could not join this challenge.");button.disabled=false;button.textContent="JOIN CHALLENGE"}
   finally{busy=false}
 }
 form.addEventListener("submit",async e=>{
   e.preventDefault();if(busy)return;
   const game=document.getElementById("createGame").value;
   const stake=Number(document.getElementById("createStake").value);
   if(!Number.isSafeInteger(stake)||stake<1000||stake>50000000){showMessage("Enter a whole Naira stake between ₦1,000 and ₦50,000,000.",true);return}
   busy=true;createButton.disabled=true;createButton.textContent="PUBLISHING…";message.style.display="none";
   try{
     const {data,error}=await client.rpc("create_public_challenge",{p_game_name:game,p_stake_amount:stake,p_visibility:document.getElementById("visibility").value,p_rules:document.getElementById("challengeRules").value.trim()||null,p_invited_player_id:invitedFriendId||null});
     if(error)throw error;
     showMessage((invitedFriendId?"Friend-only challenge invitation sent. ":"Challenge published. ")+"Match ID: "+data.match_code,false);
     form.reset();await loadSimulatorBalance();await load();
   }catch(err){showMessage(err.message||"Could not publish challenge.",true)}
   finally{busy=false;createButton.disabled=false;createButton.textContent="PUBLISH CHALLENGE"}
 });
 async function initialize(){
   const {data,error}=await client.auth.getUser();if(error)throw error;
   if(!data.user){showEmpty("Please sign in to use Challenge Arena.");form.querySelectorAll("input,select,button").forEach(x=>x.disabled=true);return}
   userId=data.user.id;await loadSimulatorBalance();await load();
 }
 searchButton.addEventListener("click",async()=>{const code=search.value.trim().toUpperCase();if(!code){await load(null);return}if(!/^IG[A-Z0-9]{6}$/.test(code)){showEmpty("Enter a valid 8-character Match ID beginning with IG.");return}try{await load(code)}catch(e){showEmpty(e.message||"Could not search for that Match ID.")}});
 search.addEventListener("input",()=>{search.value=search.value.toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,8)});
 gameFilter.addEventListener("change",()=>load().catch(e=>showEmpty(e.message)));
 document.getElementById("refreshButton").addEventListener("click",()=>load().catch(e=>showEmpty(e.message)));
 tabs.forEach(t=>t.addEventListener("click",()=>{visibilityFilter=t.dataset.filter;tabs.forEach(x=>x.classList.toggle("active",x===t));load().catch(e=>showEmpty(e.message))}));
 const params=new URLSearchParams(location.search);
 const initialCode=params.get("match_id");
 const challengeId=params.get("public_challenge_id");
 if(initialCode)search.value=initialCode.toUpperCase();
 initialize().then(async()=>{
   if(initialCode)return load(initialCode.toUpperCase());
   if(challengeId){const {data:code,error}=await client.rpc("get_public_challenge_match_code",{p_challenge_id:challengeId});if(error)throw error;search.value=code;return load(code)}
 }).catch(e=>{console.error(e);showEmpty(e.message||"Unable to load challenges.")});
 refreshTimer=window.setInterval(()=>{if(!document.hidden&&userId){load().catch(console.error);loadSimulatorBalance()}},15000);
 window.addEventListener("beforeunload",()=>clearInterval(refreshTimer));
})();