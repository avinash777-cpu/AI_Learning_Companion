-- AI Assistant — exam simulator: timed mock exams, scoring and performance reports

create table if not exists public.exam_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  exam_date date,
  prep_hours_per_week numeric,
  duration_minutes int not null default 45,
  question_count int not null default 20,
  difficulty_mix jsonb,
  topic_ids uuid[] not null,
  document_ids uuid[] not null,
  created_at timestamptz default now()
);

create table if not exists public.exam_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_id uuid references exam_plans(id) on delete set null,
  title text,
  status text not null default 'in_progress' check (status in ('in_progress','submitted','expired')),
  started_at timestamptz not null default now(),
  deadline_at timestamptz not null,
  submitted_at timestamptz,
  duration_seconds int,
  score numeric,
  max_score numeric,
  percentage numeric,
  report jsonb,
  questions jsonb not null
);

create table if not exists public.exam_answers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  attempt_id uuid not null references exam_attempts(id) on delete cascade,
  question_ref text not null,
  topic_id uuid,
  question_type text,
  difficulty smallint,
  answer jsonb,
  correct boolean,
  score numeric,
  max_score numeric,
  feedback text,
  time_spent_seconds int
);

alter table public.exam_plans enable row level security;
alter table public.exam_attempts enable row level security;
alter table public.exam_answers enable row level security;

do $$
declare
  tbl text;
begin
  foreach tbl in array array['exam_plans','exam_attempts','exam_answers']
  loop
    execute format('drop policy if exists %I on public.%I', tbl || '_own_rows', tbl);
    execute format(
      'create policy %I on public.%I for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      tbl || '_own_rows', tbl
    );
  end loop;
end
$$;

grant usage on schema public to anon, authenticated, service_role;

grant all privileges on all tables in schema public to authenticated, service_role;
grant all privileges on all sequences in schema public to authenticated, service_role;
grant execute on all functions in schema public to authenticated, service_role;

alter default privileges in schema public grant all on tables to authenticated, service_role;
alter default privileges in schema public grant all on sequences to authenticated, service_role;
alter default privileges in schema public grant execute on functions to authenticated, service_role;

create index if not exists exam_plans_user_idx on public.exam_plans (user_id);
create index if not exists exam_attempts_user_idx on public.exam_attempts (user_id);
create index if not exists exam_attempts_plan_idx on public.exam_attempts (plan_id);
create index if not exists exam_answers_user_idx on public.exam_answers (user_id);
create index if not exists exam_answers_attempt_idx on public.exam_answers (attempt_id);

notify pgrst, 'reload schema';
