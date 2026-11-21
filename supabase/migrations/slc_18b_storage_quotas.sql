-- Sierra Leone Connect — storage quotas (v1.8)
-- A signed-in member could upload without limit into their own folder (photos bucket, 5 MB a file) and fill the
-- project's storage. Uploads are now capped per member: 40 files in the photos bucket (6 photos + voice intro +
-- re-uploads), 10 verification selfies, and 200 voice notes a day.

create or replace function public._my_storage_count(p_bucket text) returns int
language sql stable security definer set search_path = public, storage as $$
  select count(*)::int from storage.objects
  where bucket_id = p_bucket and auth.uid() is not null
    and case when p_bucket = 'voice'
             then (owner = auth.uid() or owner_id = auth.uid()::text) and created_at > now() - interval '1 day'
             else (storage.foldername(name))[1] = auth.uid()::text end
$$;
revoke execute on function public._my_storage_count(text) from public, anon;
grant execute on function public._my_storage_count(text) to authenticated;

alter policy "photos insert own" on storage.objects
  with check (bucket_id in ('photos','verifications') and (storage.foldername(name))[1] = auth.uid()::text
              and public._my_storage_count(bucket_id) < case bucket_id when 'photos' then 40 else 10 end);

alter policy "voice insert member" on storage.objects
  with check (bucket_id = 'voice' and public._is_member_txt((storage.foldername(name))[1]) and public._my_storage_count('voice') < 200);
