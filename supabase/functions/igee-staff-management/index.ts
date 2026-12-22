import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"https://igeearena.github.io","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const allowed=new Set(["dashboard.view","players.view","players.freeze","players.restore","players.edit_profile","players.restrict_chat","appeals.view","appeals.review","reports.view","reports.review","matches.view","matches.manage","tournaments.view","tournaments.manage","finance.view","finance.wallets.view","finance.deposits.view","finance.withdrawals.view","finance.withdrawals.review","finance.ledger.view","finance.export","support.view","support.manage","announcements.manage","activity.view"]);
const reply=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers:cors});
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({error:"Method not allowed"},405);
 try{
  const url=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY"),secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!anon||!secret)return reply({error:"Staff management service is not configured."},500);
  const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");if(!token)return reply({error:"Sign in is required."},401);
  const caller=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+token}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:authData,error:authError}=await caller.auth.getUser(token);if(authError||!authData.user)return reply({error:"Invalid session."},401);
  const admin=createClient(url,secret,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:actor,error:actorError}=await admin.from("admin_users").select("role,is_active,access_status").eq("user_id",authData.user.id).maybeSingle();
  if(actorError)throw actorError;if(!actor||actor.role!=="super_admin"||!actor.is_active||actor.access_status!=="active")return reply({error:"Only the active Super Administrator can manage staff."},403);
  const body=await req.json(),action=String(body.action||"");
  const clean=(v:unknown)=>Array.isArray(v)?[...new Set(v.map(String).filter(x=>allowed.has(x)))]:[];
  if(action==="list"){
   const {data:rows,error}=await admin.from("admin_users").select("user_id,role,is_active,permissions,display_name,access_status,created_at").eq("role","staff").order("created_at",{ascending:false});if(error)throw error;
   const staff=[];for(const row of rows||[]){const {data:u}=await admin.auth.admin.getUserById(row.user_id);staff.push({...row,email:u?.user?.email||"Email unavailable"})}return reply({staff});
  }
  if(action==="create"){
   const email=String(body.email||"").trim().toLowerCase(),name=String(body.display_name||"").trim(),password=String(body.password||""),permissions=clean(body.permissions);
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply({error:"Enter a valid staff email."},400);
   if(name.length<2||name.length>70)return reply({error:"Staff name must contain 2–70 characters."},400);
   if(password.length<12||password.length>128)return reply({error:"Initial password must be at least 12 characters."},400);
   if(!permissions.includes("dashboard.view"))permissions.push("dashboard.view");
   const {data:created,error:createError}=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{full_name:name,name,account_type:"igee_staff"}});
   if(createError){const m=createError.message||"Could not create this account.";const friendly=/already been registered|already exists|already registered/i.test(m)?"This email already has an IGEE ARENA login. Use another authorised email address.":m;return reply({error:friendly},400)}
   const {error:insertError}=await admin.from("admin_users").insert({user_id:created.user.id,role:"staff",is_active:true,access_status:"active",display_name:name,permissions,created_by:authData.user.id});
   if(insertError){await admin.auth.admin.deleteUser(created.user.id);console.error("Staff profile insert failed:",insertError.message);throw new Error("The login was created but its staff permissions could not be saved. The temporary login was removed. Please try again.")}
   await admin.from("admin_activity_logs").insert({admin_user_id:authData.user.id,action:"STAFF_ACCOUNT_CREATED",target_type:"staff",target_id:created.user.id,details:{email,display_name:name,permissions}});
   return reply({success:true,email});
  }
  const id=String(body.staff_id||"");if(!/^[0-9a-f-]{36}$/i.test(id))return reply({error:"Invalid staff account."},400);
  const {data:target,error:targetError}=await admin.from("admin_users").select("user_id,role").eq("user_id",id).maybeSingle();if(targetError)throw targetError;if(!target||target.role!=="staff")return reply({error:"Staff account not found."},404);
  if(action==="permissions"){const permissions=clean(body.permissions);if(!permissions.includes("dashboard.view"))permissions.push("dashboard.view");const {error}=await admin.from("admin_users").update({permissions,updated_at:new Date().toISOString()}).eq("user_id",id);if(error)throw error;await admin.from("admin_activity_logs").insert({admin_user_id:authData.user.id,action:"STAFF_PERMISSIONS_UPDATED",target_type:"staff",target_id:id,details:{permissions}});return reply({success:true})}
  if(action==="status"){
   const status=String(body.status||"");if(!["active","suspended","revoked"].includes(status))return reply({error:"Invalid staff status."},400);
   const {error}=await admin.from("admin_users").update({is_active:status==="active",access_status:status,updated_at:new Date().toISOString()}).eq("user_id",id);if(error)throw error;
   const {error:banError}=await admin.auth.admin.updateUserById(id,{ban_duration:status==="active"?"none":"876000h"});
   await admin.from("admin_activity_logs").insert({admin_user_id:authData.user.id,action:status==="active"?"STAFF_ACCESS_REACTIVATED":status==="suspended"?"STAFF_ACCESS_SUSPENDED":"STAFF_ACCESS_REVOKED",target_type:"staff",target_id:id,details:{status}});
   return reply({success:true,warning:banError?"Database permissions are disabled, but Supabase could not apply the login block: "+banError.message:undefined});
  }
  return reply({error:"Unknown action."},400);
 }catch(e){console.error("IGEE staff management error:",e instanceof Error?e.message:String(e));return reply({error:e instanceof Error?e.message:"Staff request failed."},500)}
});