import { createClient } from "npm:@supabase/supabase-js@2";
const cors = {"Access-Control-Allow-Origin":"https://igeearena.github.io","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:cors});
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({error:"Method not allowed."},405);
 try{
  const url=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!anon||!service)return reply({error:"Deletion service is not configured."},500);
  const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
  if(!token)return reply({error:"Sign in is required."},401);
  const caller=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+token}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:authData,error:authError}=await caller.auth.getUser(token);
  if(authError||!authData.user)return reply({error:"Your session is invalid. Please sign in again."},401);
  const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:actor,error:actorError}=await admin.from("admin_users").select("role,is_active,access_status").eq("user_id",authData.user.id).maybeSingle();
  if(actorError)throw actorError;
  if(!actor||actor.role!=="super_admin"||actor.is_active!==true||actor.access_status!=="active")return reply({error:"Only the active Super Administrator can permanently delete player accounts."},403);
  const body=await req.json(),targetId=String(body.user_id||""),reason=String(body.reason||"").trim(),deleteFinancial=body.delete_financial_records===true;
  if(!/^[0-9a-f-]{36}$/i.test(targetId))return reply({error:"Invalid player account."},400);
  if(targetId===authData.user.id)return reply({error:"You cannot delete your own administrator account."},403);
  if(reason.length<3||reason.length>1000)return reply({error:"Enter a reason between 3 and 1000 characters."},400);
  const {data:targetAdmin,error:targetAdminError}=await admin.from("admin_users").select("user_id").eq("user_id",targetId).maybeSingle();
  if(targetAdminError)throw targetAdminError;
  if(targetAdmin)return reply({error:"Administrator and staff accounts are protected."},403);
  const storageFiles:Record<string,string[]>={};
  const addFiles=(bucket:string|null,path:string|null)=>{if(bucket&&path)(storageFiles[bucket]||=[]).push(path)};
  const [profile,matchFiles,teamFiles,spectatorFiles]=await Promise.all([
   admin.from("profiles").select("avatar_path").eq("id",targetId).maybeSingle(),
   admin.from("match_evidence").select("bucket_id,object_path").eq("uploaded_by",targetId),
   admin.from("team_match_evidence").select("bucket_id,object_path").eq("uploaded_by",targetId),
   admin.from("spectator_evidence").select("bucket_id,object_path").eq("player_id",targetId)
  ]);
  for(const result of [profile,matchFiles,teamFiles,spectatorFiles])if(result.error)throw result.error;
  if(profile.data?.avatar_path)addFiles("profile-photos",profile.data.avatar_path);
  for(const row of [...(matchFiles.data||[]),...(teamFiles.data||[]),...(spectatorFiles.data||[])])addFiles(row.bucket_id,row.object_path);
  const {data:cleanup,error:cleanupError}=await admin.rpc("admin_delete_player_data",{p_actor_id:authData.user.id,p_target_id:targetId,p_reason:reason,p_delete_financial_records:deleteFinancial});
  if(cleanupError)return reply({error:cleanupError.message},400);
  const storageWarnings:string[]=[];
  for(const [bucket,paths] of Object.entries(storageFiles)){
   const {error}=await admin.storage.from(bucket).remove([...new Set(paths)]);
   if(error)storageWarnings.push(bucket+": "+error.message);
  }
  const {error:deleteError}=await admin.auth.admin.deleteUser(targetId);
  if(deleteError){console.error("Player data cleaned but Auth deletion failed:",deleteError.message);return reply({error:"Player data was cleaned, but Supabase could not remove the login. Retry the deletion or contact support.",cleanup,storage_warnings:storageWarnings},500)}
  return reply({success:true,cleanup,storage_warnings:storageWarnings});
 }catch(error){console.error("IGEE player deletion error:",error instanceof Error?error.message:String(error));return reply({error:error instanceof Error?error.message:"Account deletion failed."},500)}
});