-- =====================================================================
--  Family Fund — payment receipts (screenshots / PDFs)
--  Run ONCE in Supabase Dashboard → SQL Editor, after schema.sql.
--  Safe to re-run.
--
--  Files go in a PRIVATE storage bucket called "receipts", in one folder
--  per member:  receipts/<member id>/<payment id>.jpg
--  • Admins can upload, view, replace and delete any receipt.
--  • Members can view only the receipts for their own payments.
--  • Nobody can open a receipt without signing in (links expire after 5 min).
-- =====================================================================

-- 1. Link each payment to its receipt file
alter table public.payments add column if not exists receipt_path text;

-- 2. Private bucket: max 5 MB per file, images and PDFs only
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 3. Who can do what with receipt files
drop policy if exists "fund admins manage receipts"  on storage.objects;
drop policy if exists "fund members read own receipts" on storage.objects;

create policy "fund admins manage receipts" on storage.objects
  for all to authenticated
  using      (bucket_id = 'receipts' and public.is_admin())
  with check (bucket_id = 'receipts' and public.is_admin());

create policy "fund members read own receipts" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] in (
      select m.id::text from public.members m
      where m.email = public.auth_email() and m.active)
  );
