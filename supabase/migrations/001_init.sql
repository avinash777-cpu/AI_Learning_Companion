-- AI Assistant — initial schema
-- Run with: supabase db push  (or paste into the SQL editor)

create extension if not exists vector;
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  storage_path text not null,
  size_bytes integer,
  status text not null default 'uploading'
    check (status in ('uploading', 'processing', 'ready', 'failed')),
  error text,
  page_count integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.topics (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  name text not null,
  summary text,
  created_at timestamptz not null default now()
);

create table if not exists public.chunks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  topic_id uuid references public.topics(id) on delete set null,
  content text not null,
  page_start integer,
  page_end integer,
  chunk_index integer,
  embedding vector(1024),
  created_at timestamptz not null default now()
);

create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  topic_id uuid references public.topics(id) on delete set null,
  difficulty text not null default 'medium'
    check (difficulty in ('easy', 'medium', 'hard')),
  created_at timestamptz not null default now()
);

create table if not exists public.questions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  topic_id uuid references public.topics(id) on delete set null,
  position integer not null,
  question text not null,
  type text not null check (type in ('mcq', 'short')),
  options jsonb,
  correct_index integer,
  reference_answer text,
  explanation text,
  source_page integer
);

create table if not exists public.attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  score numeric not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.attempt_answers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  attempt_id uuid not null references public.attempts(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  answer text,
  correct boolean not null default false,
  score numeric not null default 0,
  feedback text
);

create table if not exists public.topic_stats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  topic_id uuid not null references public.topics(id) on delete cascade,
  accuracy numeric not null default 0,
  attempts integer not null default 0,
  questions_answered integer not null default 0,
  correct_count numeric not null default 0,
  updated_at timestamptz not null default now(),
  unique (user_id, topic_id)
);

create table if not exists public.roadmaps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_id uuid references public.documents(id) on delete cascade,
  steps jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_id uuid references public.documents(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  sources jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.study_activity (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  date date not null,
  minutes integer not null default 0,
  events integer not null default 0,
  unique (user_id, date)
);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------

create index if not exists documents_user_idx on public.documents (user_id, created_at desc);
create index if not exists topics_document_idx on public.topics (document_id);
create index if not exists chunks_document_idx on public.chunks (document_id);
create index if not exists chunks_topic_idx on public.chunks (topic_id);
create index if not exists quizzes_document_idx on public.quizzes (document_id);
create index if not exists questions_quiz_idx on public.questions (quiz_id);
create index if not exists attempts_user_idx on public.attempts (user_id, created_at);
create index if not exists attempt_answers_attempt_idx on public.attempt_answers (attempt_id);
create index if not exists attempt_answers_question_idx on public.attempt_answers (question_id);
create index if not exists topic_stats_user_idx on public.topic_stats (user_id);
create index if not exists roadmaps_user_idx on public.roadmaps (user_id, created_at desc);
create index if not exists chat_messages_document_idx on public.chat_messages (document_id, created_at);
create index if not exists study_activity_user_idx on public.study_activity (user_id, date);

-- Vector similarity index (cosine).
create index if not exists chunks_embedding_idx
  on public.chunks using hnsw (embedding vector_cosine_ops);

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------

alter table public.documents enable row level security;
alter table public.topics enable row level security;
alter table public.chunks enable row level security;
alter table public.quizzes enable row level security;
alter table public.questions enable row level security;
alter table public.attempts enable row level security;
alter table public.attempt_answers enable row level security;
alter table public.topic_stats enable row level security;
alter table public.roadmaps enable row level security;
alter table public.chat_messages enable row level security;
alter table public.study_activity enable row level security;

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'documents', 'topics', 'chunks', 'quizzes', 'questions', 'attempts',
    'attempt_answers', 'topic_stats', 'roadmaps', 'chat_messages', 'study_activity'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', tbl || '_own_rows', tbl);
    execute format(
      'create policy %I on public.%I for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      tbl || '_own_rows', tbl
    );
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- Grants (project was created without automatic API access)
-- ---------------------------------------------------------------------------

grant usage on schema public to anon, authenticated, service_role;

grant all privileges on all tables in schema public to authenticated, service_role;
grant all privileges on all sequences in schema public to authenticated, service_role;
grant execute on all functions in schema public to authenticated, service_role;

alter default privileges in schema public grant all on tables to authenticated, service_role;
alter default privileges in schema public grant all on sequences to authenticated, service_role;
alter default privileges in schema public grant execute on functions to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- RAG similarity search
-- ---------------------------------------------------------------------------

create or replace function public.match_chunks(
  query_embedding vector(1024),
  doc_id uuid,
  match_count integer default 6
)
returns table (
  id uuid,
  content text,
  page_start integer,
  page_end integer,
  topic_id uuid,
  similarity double precision
)
language sql
stable
as $$
  select
    c.id,
    c.content,
    c.page_start,
    c.page_end,
    c.topic_id,
    1 - (c.embedding <=> query_embedding) as similarity
  from public.chunks c
  where c.document_id = doc_id
    and c.embedding is not null
    and (auth.uid() is null or c.user_id = auth.uid())
  order by c.embedding <=> query_embedding
  limit greatest(1, least(match_count, 12));
$$;

grant execute on function public.match_chunks(vector, uuid, integer)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Study activity counter (service-role / server only)
-- ---------------------------------------------------------------------------

create or replace function public.bump_study_activity(
  p_user uuid,
  p_minutes integer,
  p_events integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.study_activity (user_id, date, minutes, events)
  values (p_user, current_date, greatest(coalesce(p_minutes, 0), 0), greatest(coalesce(p_events, 0), 0))
  on conflict (user_id, date) do update
    set minutes = public.study_activity.minutes + greatest(coalesce(p_minutes, 0), 0),
        events = public.study_activity.events + greatest(coalesce(p_events, 0), 0);
end;
$$;

grant execute on function public.bump_study_activity(uuid, integer, integer)
  to authenticated, service_role;

-- This one must not be callable by end users (it takes an arbitrary user id).
revoke execute on function public.bump_study_activity(uuid, integer, integer)
  from authenticated, anon;

-- ---------------------------------------------------------------------------
-- Storage bucket + policies
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('documents', 'documents', false)
on conflict (id) do nothing;

drop policy if exists "documents_select_own" on storage.objects;
drop policy if exists "documents_insert_own" on storage.objects;
drop policy if exists "documents_update_own" on storage.objects;
drop policy if exists "documents_delete_own" on storage.objects;

create policy "documents_select_own"
  on storage.objects for select to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "documents_insert_own"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "documents_update_own"
  on storage.objects for update to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "documents_delete_own"
  on storage.objects for delete to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);
