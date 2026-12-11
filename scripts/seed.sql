-- AI Assistant — demo seed script
--
-- NOT run automatically. Creates a demo-ready state for a given user:
-- inserts a sample document, topics, notes (with flashcards), and review items
-- with varied review states so the Review panel demonstrates due/new cards.
--
-- Usage:
--   1. Create a demo user (via Supabase Dashboard or the auth API) and note its
--      auth.users id.
--   2. Replace '00000000-0000-0000-0000-000000000000' below with that user id.
--   3. Run: psql -d <supabase-project-db> -f scripts/seed.sql
--      (or paste into the Supabase SQL Editor).
--
-- Warning: this inserts rows into topics, topic_notes, flashcards, review_items,
-- and review_log for the given user id. Run on a demo account only.

\set demo_user_id '00000000-0000-0000-0000-000000000000'

-- 1. Demo document
INSERT INTO public.documents (id, user_id, name, storage_path, size_bytes, status, page_count, error, created_at, updated_at)
VALUES (
  '11111111-1111-1111-1111-111111111111',
  :'demo_user_id',
  'Demo Study Material',
  :'demo_user_id' || '/demo-study-material.pdf',
  245760,
  'ready',
  6,
  NULL,
  now() - interval '2 days',
  now() - interval '2 days'
) ON CONFLICT (id) DO NOTHING;

-- 2. Topics
INSERT INTO public.topics (id, user_id, document_id, name, summary, created_at) VALUES
  ('22222222-2222-2222-2222-222222222222', :'demo_user_id', '11111111-1111-1111-1111-111111111111', 'HTML Definition', 'HTML is the standard markup language for documents.', now() - interval '2 days'),
  ('33333333-3333-3333-3333-333333333333', :'demo_user_id', '11111111-1111-1111-1111-111111111111', 'CSS Basics', 'Cascading Style Sheets style HTML documents.', now() - interval '2 days')
ON CONFLICT (id) DO NOTHING;

-- 3. Topic notes (with content) for both topics
INSERT INTO public.topic_notes (user_id, topic_id, document_id, content, source_pages, read_at, created_at)
SELECT
  :'demo_user_id',
  t.id,
  t.document_id,
  jsonb_build_object(
    'overview', 'Overview of ' || t.name,
    'key_points', ARRAY['Key point one for ' || t.name, 'Key point two for ' || t.name],
    'sections', '[]'::jsonb,
    'definitions', jsonb_build_array(
      jsonb_build_object('term', 'HTML', 'meaning', 'HyperText Markup Language, the standard markup language for documents.', 'source_page', 1)
    ),
    'examples', '[]'::jsonb,
    'common_mistakes', ARRAY['Confusing HTML with CSS is a common mistake for beginners.'],
    'quick_recap', ARRAY['HTML structures the page and CSS styles it.']
  ),
  ARRAY[1],
  now() - interval '1 day',
  now() - interval '2 days'
FROM public.topics t
WHERE t.user_id = :'demo_user_id'
ON CONFLICT (user_id, topic_id) DO NOTHING;

-- 4. Flashcards derived from the notes (ready for review)
INSERT INTO public.flashcards (id, user_id, topic_id, document_id, front, back, source_page, source_kind, created_at)
SELECT
  gen_random_uuid(),
  :'demo_user_id',
  tn.topic_id,
  tn.document_id,
  'What is HTML?',
  'HyperText Markup Language, the standard markup language for documents.',
  1,
  'definition',
  now() - interval '2 days'
FROM public.topic_notes tn
WHERE tn.user_id = :'demo_user_id'
ON CONFLICT DO NOTHING;

-- 5. Review items with varied states
-- A brand-new card (never rated)
INSERT INTO public.review_items (id, user_id, topic_id, document_id, flashcard_id, question_id, kind, ease, interval_days, repetitions, lapses, due_at, last_rating, last_reviewed_at, created_at)
SELECT
  gen_random_uuid(),
  :'demo_user_id',
  tn.topic_id,
  tn.document_id,
  f.id,
  NULL,
  'flashcard',
  2.5,
  0,
  0,
  0,
  now() - interval '1 hour',   -- due now
  NULL,
  NULL,
  now() - interval '2 days'
FROM public.flashcards f
WHERE f.user_id = :'demo_user_id'
ON CONFLICT DO NOTHING;

-- A card rated Good previously (due in 3 days)
INSERT INTO public.review_items (id, user_id, topic_id, document_id, flashcard_id, question_id, kind, ease, interval_days, repetitions, lapses, due_at, last_rating, last_reviewed_at, created_at)
SELECT
  gen_random_uuid(),
  :'demo_user_id',
  tn.topic_id,
  tn.document_id,
  f.id,
  NULL,
  'flashcard',
  2.65,
  3,
  1,
  0,
  now() + interval '3 days',
  'good',
  now() - interval '1 day',
  now() - interval '2 days'
FROM public.flashcards f
CROSS JOIN public.topic_notes tn
WHERE f.user_id = :'demo_user_id' AND tn.user_id = :'demo_user_id'
ON CONFLICT DO NOTHING;

-- Review log entries so retention displays
INSERT INTO public.review_log (user_id, review_item_id, topic_id, rating, interval_before, interval_after, reviewed_at, correct)
SELECT
  :'demo_user_id',
  ri.id,
  ri.topic_id,
  'good',
  0,
  1,
  now() - interval '1 day',
  true
FROM public.review_items ri
WHERE ri.user_id = :'demo_user_id' AND ri.last_rating = 'good'
ON CONFLICT DO NOTHING;

-- A card rated Easy previously (due in 7 days)
INSERT INTO public.review_items (id, user_id, topic_id, document_id, flashcard_id, question_id, kind, ease, interval_days, repetitions, lapses, due_at, last_rating, last_reviewed_at, created_at)
SELECT
  gen_random_uuid(),
  :'demo_user_id',
  tn.topic_id,
  tn.document_id,
  f.id,
  NULL,
  'flashcard',
  2.75,
  7,
  2,
  0,
  now() + interval '7 days',
  'easy',
  now() - interval '2 days',
  now() - interval '2 days'
FROM public.flashcards f
CROSS JOIN public.topic_notes tn
WHERE f.user_id = :'demo_user_id' AND tn.user_id = :'demo_user_id'
ON CONFLICT DO NOTHING;

-- A card rated Forgot previously (due tomorrow)
INSERT INTO public.review_items (id, user_id, topic_id, document_id, flashcard_id, question_id, kind, ease, interval_days, repetitions, lapses, due_at, last_rating, last_reviewed_at, created_at)
SELECT
  gen_random_uuid(),
  :'demo_user_id',
  tn.topic_id,
  tn.document_id,
  f.id,
  NULL,
  'flashcard',
  2.3,
  1,
  0,
  1,
  now() + interval '1 day',
  'forgot',
  now() - interval '2 days',
  now() - interval '2 days'
FROM public.flashcards f
CROSS JOIN public.topic_notes tn
WHERE f.user_id = :'demo_user_id' AND tn.user_id = :'demo_user_id'
ON CONFLICT DO NOTHING;

SELECT 'Seed complete. Review panel should now show due/new cards for the demo user.' AS status;
