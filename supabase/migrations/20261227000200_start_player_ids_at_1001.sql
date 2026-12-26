-- Start newly registered player IDs at 1001. Existing player IDs remain unchanged.
alter sequence public.player_id_seq minvalue 1001 restart with 1001;
