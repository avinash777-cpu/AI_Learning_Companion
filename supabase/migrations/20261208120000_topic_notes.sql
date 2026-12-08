-- AI Assistant — per-topic study notes
-- Run with: supabase db push  (or paste into the SQL editor)

create table if not exists public.topic_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  topic_id uuid not null references public.topics(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  content jsonb not null,
  source_pages int[],
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, topic_id)
);

create index if not exists topic_notes_user_idx on public.topic_notes (user_id);
create index if not exists topic_notes_document_idx on public.topic_notes (document_id);
create index if not exists topic_notes_topic_idx on public.topic_notes (topic_id);

alter table public.topic_notes enable row level security;

drop policy if exists topic_notes_select_own on public.topic_notes;
drop policy if exists topic_notes_insert_own on public.topic_notes;
drop policy if exists topic_notes_update_own on public.topic_notes;
drop policy if exists topic_notes_delete_own on public.topic_notes;

create policy topic_notes_select_own
  on public.topic_notes for select to authenticated
  using (auth.uid() = user_id);

create policy topic_notes_insert_own
  on public.topic_notes for insert to authenticated
  with check (auth.uid() = user_id);

create policy topic_notes_update_own
  on public.topic_notes for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy topic_notes_delete_own
  on public.topic_notes for delete to authenticated
  using (auth.uid() = user_id);

grant all privileges on public.topic_notes to authenticated, service_role;
