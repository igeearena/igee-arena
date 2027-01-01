revoke all on function public.admin_review_settle_match_result(uuid,uuid,text) from anon, public;
grant execute on function public.admin_review_settle_match_result(uuid,uuid,text) to authenticated;