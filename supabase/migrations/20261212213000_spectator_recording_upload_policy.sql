-- Allow an authenticated player to upload only their own active spectator session recording.
drop policy if exists "Players can upload their own spectator recording" on storage.objects;
create policy "Players can upload their own spectator recording"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'spectator-recordings'
  and (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  and (storage.foldername(name))[2] = auth.uid()::text
  and (storage.filename(name) = 'recording.mp4')
  and exists (
    select 1
    from public.spectator_sessions s
    where s.id::text = (storage.foldername(name))[1]
      and s.player_id = auth.uid()
      and s.session_status in ('created','active')
  )
);
