-- AI Assistant — misconception detector
-- Run with: supabase db push  (or paste into the SQL editor)

create table if not exists public.misconceptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  topic_id uuid references public.topics(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  attempt_id uuid not null references public.attempts(id) on delete cascade,
  question_id uuid,
  category text,
  confidence text,
  concept text,
  diagnosis text,
  evidence jsonb,
  explanation text,
  followup jsonb,
  followup_answer jsonb,
  status text not null default 'open',
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index if not exists misconceptions_user_status_idx
  on public.misconceptions (user_id, status, created_at desc);
create index if not exists misconceptions_user_topic_idx
  on public.misconceptions (user_id, topic_id, status);
create index if not exists misconceptions_user_attempt_idx
  on public.misconceptions (user_id, attempt_id);
create index if not exists misconceptions_document_idx
  on public.misconceptions (document_id, status);

alter table public.misconceptions enable row level security;

drop policy if exists misconceptions_own_rows on public.misconceptions;

create policy misconceptions_own_rows
  on public.misconceptions for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant all privileges on public.misconceptions to authenticated, service_role;
