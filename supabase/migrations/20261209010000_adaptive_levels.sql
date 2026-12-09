-- AI Assistant — adaptive per-topic difficulty levels
-- Run with: supabase db push  (or paste into the SQL editor)

create table if not exists public.topic_levels (
  user_id uuid not null references auth.users(id) on delete cascade,
  topic_id uuid not null references public.topics(id) on delete cascade,
  level smallint not null default 2 check (level between 1 and 3),
  answers_since_change integer not null default 0,
  last_change text not null default 'none' check (last_change in ('up', 'down', 'none')),
  reason text,
  updated_at timestamptz not null default now(),
  primary key (user_id, topic_id)
);

create index if not exists topic_levels_user_idx on public.topic_levels (user_id);

alter table public.topic_levels enable row level security;

drop policy if exists topic_levels_select_own on public.topic_levels;
drop policy if exists topic_levels_insert_own on public.topic_levels;
drop policy if exists topic_levels_update_own on public.topic_levels;
drop policy if exists topic_levels_delete_own on public.topic_levels;

create policy topic_levels_select_own
  on public.topic_levels for select to authenticated
  using (auth.uid() = user_id);

create policy topic_levels_insert_own
  on public.topic_levels for insert to authenticated
  with check (auth.uid() = user_id);

create policy topic_levels_update_own
  on public.topic_levels for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy topic_levels_delete_own
  on public.topic_levels for delete to authenticated
  using (auth.uid() = user_id);

grant all privileges on public.topic_levels to authenticated, service_role;

alter table public.questions add column if not exists difficulty smallint;

notify pgrst, 'reload schema';
