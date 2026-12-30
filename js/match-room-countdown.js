"use strict";
(function(){
 const client=window.igeeSupabase;
 const params=new URLSearchParams(location.search);
 const id=params.get("match_id")||params.get("id");
 const display=document.getElementById("matchCountdown");
 if(!client||!id||!display)return;
 let target=null,interval=null,loading=false,started=false;
 function render(){
   if(!target){display.textContent="00:00:00";return}
   const ms=target-Date.now();
   if(ms>0){
     const seconds=Math.ceil(ms/1000);
     display.textContent="00:00:"+String(seconds).padStart(2,"0");
     return;
   }
   display.textContent="00:00:00";
   if(!started){
     started=true;
     const hint=display.parentElement&&display.parentElement.querySelector("p");
     if(hint)hint.textContent="COUNTDOWN COMPLETE — OPEN DREAM LEAGUE SOCCER AND ENTER YOUR SHARED FRIEND MATCH CODE.";
     window.dispatchEvent(new CustomEvent("igee-dls-countdown-complete",{detail:{matchId:id}}));
   }
   if(interval){clearInterval(interval);interval=null}
 }
 async function init(){
   if(loading)return;loading=true;
   try{
     const {data,error}=await client.from("arena_matches").select("start_countdown_at,scheduled_at").eq("id",id).maybeSingle();
     if(error)throw error;
     const value=data&&(data.start_countdown_at||data.scheduled_at);
     target=value?new Date(value).getTime():null;
     if(target&&!Number.isFinite(target))target=null;
     render();
     if(target&&target>Date.now()&&!interval)interval=setInterval(render,200);
   }catch(e){display.textContent="00:00:00";console.warn("Match countdown unavailable",e)}
   finally{loading=false}
 }
 init();
 document.addEventListener("visibilitychange",()=>{if(!document.hidden)render()});
 window.addEventListener("beforeunload",()=>{if(interval)clearInterval(interval)});
})();
