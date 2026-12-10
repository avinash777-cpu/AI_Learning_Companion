-- AI Assistant — spaced repetition: flashcards, review scheduling, revision quizzes

create table if not exists public.flashcards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  topic_id uuid not null references public.topics(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  front text not null,
  back text not null,
  source_page int,
  source_kind text default 'notes',
  created_at timestamptz not null default now()
);

create table if not exists public.review_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  topic_id uuid not null references public.topics(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  flashcard_id uuid null references public.flashcards(id) on delete cascade,
  question_id uuid null references public.questions(id) on delete cascade,
  kind text not null check (kind in ('flashcard','question')),
  ease numeric not null default 2.5,
  interval_days numeric not null default 0,
  repetitions int not null default 0,
  lapses int not null default 0,
  due_at timestamptz not null default now(),
  last_rating text check (last_rating in ('easy','good','hard','forgot')),
  last_reviewed_at timestamptz null,
  created_at timestamptz not null default now(),
  unique nulls not distinct (user_id, flashcard_id, question_id)
);

create table if not exists public.review_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  review_item_id uuid references public.review_items(id) on delete cascade,
  topic_id uuid not null references public.topics(id) on delete cascade,
  rating text not null,
  interval_before numeric,
  interval_after numeric,
  reviewed_at timestamptz not null default now(),
  correct boolean null
);

alter table public.flashcards enable row level security;
alter table public.review_items enable row level security;
alter table public.review_log enable row level security;

drop policy if exists flashcards_own_rows on public.flashcards;
drop policy if exists review_items_own_rows on public.review_items;
drop policy if exists review_log_own_rows on public.review_log;

create policy flashcards_own_rows
  on public.flashcards for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy review_items_own_rows
  on public.review_items for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy review_log_own_rows
  on public.review_log for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant all privileges on public.flashcards to authenticated, service_role;
grant all privileges on public.review_items to authenticated, service_role;
grant all privileges on public.review_log to authenticated, service_role;

create index if not exists review_items_user_due_idx on public.review_items (user_id, due_at);
create index if not exists review_items_user_topic_idx on public.review_items (user_id, topic_id);
create index if not exists flashcards_user_topic_idx on public.flashcards (user_id, topic_id);
create index if not exists review_log_user_idx on public.review_log (user_id, reviewed_at);

notify pgrst, 'reload schema';
