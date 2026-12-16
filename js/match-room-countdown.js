"use strict";
(function(){
 const client=window.igeeSupabase;
 const params=new URLSearchParams(location.search);
 const id=params.get("match_id")||params.get("id");
 const display=document.getElementById("matchCountdown");
 if(!client||!id||!display)return;
 let target=null,interval=null,loading=false;
 function render(){
   if(!target){display.textContent="00:00:00";return}
   const seconds=Math.max(0,Math.floor((target-Date.now())/1000));
   const hours=String(Math.floor(seconds/3600)).padStart(2,"0");
   const minutes=String(Math.floor((seconds%3600)/60)).padStart(2,"0");
   const secs=String(seconds%60).padStart(2,"0");
   display.textContent=hours+":"+minutes+":"+secs;
   if(seconds===0&&interval){clearInterval(interval);interval=null}
 }
 async function init(){
   if(loading)return;loading=true;
   try{
     const {data,error}=await client.from("arena_matches").select("scheduled_at").eq("id",id).maybeSingle();
     if(error)throw error;
     target=data&&data.scheduled_at?new Date(data.scheduled_at).getTime():null;
     if(target&&!Number.isFinite(target))target=null;
     render();
     if(target&&target>Date.now()&&!interval)interval=setInterval(render,1000);
   }catch(e){display.textContent="00:00:00";console.warn("Match countdown unavailable",e)}
   finally{loading=false}
 }
 init();
 document.addEventListener("visibilitychange",()=>{if(!document.hidden)render()});
 window.addEventListener("beforeunload",()=>{if(interval)clearInterval(interval)});
})();