"use strict";
(async function(){
  const db=window.igeeSupabase;
  if(!db)return;
  const page=(location.pathname.split("/").pop()||"").toLowerCase();
  const allowed=["dashboard.html","wallet.html","player-appeal.html","world-chat.html","login.html","register.html"];
  if(allowed.includes(page))return;
  try{
    const {data:{user},error:userError}=await db.auth.getUser();
    if(userError||!user){location.replace("login.html");return;}
    const {data,error}=await db.rpc("get_my_account_access");
    if(error)throw error;
    if(data?.[0]?.is_frozen)location.replace("dashboard.html");
  }catch(error){
    console.error("Account access check failed:",error);
    document.body.innerHTML='<main style="max-width:600px;margin:15vh auto;padding:24px;color:#fff;background:#111126;border:1px solid #59418d;border-radius:14px;font:14px Arial">We could not verify your account access. Please refresh or sign in again.</main>';
  }
})();