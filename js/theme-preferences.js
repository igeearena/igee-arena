"use strict";
(async function applyIgeeTheme(){
  function apply(prefs){
    const selected=prefs?.theme||"dark";
    const actual=selected==="system"?(window.matchMedia&&matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"):selected;
    document.documentElement.dataset.theme=actual;
    let style=document.getElementById("igee-global-theme");
    if(!style){style=document.createElement("style");style.id="igee-global-theme";document.head.appendChild(style)}
    if(actual==="light"){
      style.textContent=`
        body{background:#f3f6fc!important;color:#152039!important}
        .page,.dashboard,.chat-page,.settings-page{color:#152039!important}
        .panel,.challenge,.settings-card,.profile-actions,.edit-card,.info-card,.history-empty,.chat-box,.private-chat-layout,.arena-challenge-card,.arena-game-card,.group{background:#fff!important;color:#152039!important;border-color:#dce4f1!important}
        .setting-copy small,.muted,.intro p,.hero p,.profile-info p,.info-row span{color:#596780!important}
        .arena-bottom-nav{background:#fffF!important;border-color:#dce4f1!important}
        .arena-bottom-nav a,.arena-bottom-nav button{color:#53617a!important}
        .arena-bottom-nav .active{color:#6940d6!important}
        input,select,textarea{background:#f8faff!important;color:#152039!important;border-color:#cbd6e8!important}
        .arena-section-heading h2,.section-title,.setting-copy strong{color:#152039!important}
      `;
    }else{style.textContent=""}
  }
  try{
    let userId=null;
    if(window.igeeSupabase){const {data}=await window.igeeSupabase.auth.getUser();userId=data?.user?.id||null}
    let prefs={};
    let key=userId?"igee_settings_"+userId:null;
    if(!key){try{key=Object.keys(localStorage).find(k=>k.startsWith("igee_settings_"))||null}catch(_){}}
    try{prefs=JSON.parse(key?localStorage.getItem(key)||"{}":"{}")}catch(_){}
    apply(prefs);
    if(window.matchMedia){matchMedia("(prefers-color-scheme: light)").addEventListener?.("change",()=>{try{const p=JSON.parse(key?localStorage.getItem(key)||"{}":"{}");if(p.theme==="system")apply(p)}catch(_){}})}
  }catch(_){apply({theme:"dark"})}
})();