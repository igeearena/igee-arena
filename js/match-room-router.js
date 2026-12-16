"use strict";
(function(){
 const client=window.igeeSupabase;
 const params=new URLSearchParams(location.search);
 const id=params.get("match_id")||params.get("id");
 if(!client||!id)return;
 client.from("arena_matches").select("game_name").eq("id",id).maybeSingle().then(({data,error})=>{
   if(error||!data||!data.game_name)return;
   const game=String(data.game_name).toLowerCase();
   const target=game.includes("efootball")?"efootball-match-room.html":"dls-match-room.html";
   if(!location.pathname.endsWith("/"+target))location.replace(target+"?match_id="+encodeURIComponent(id));
 }).catch(error=>console.warn("Could not route match room",error));
})();