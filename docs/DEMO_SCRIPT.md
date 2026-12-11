# AI Assistant — 5-Minute Demo Script

## Setup (before the demo)

1. Have the repo running: `npm run dev` (starts Vite on :5173 and the API on :8787).
2. Have a document ready to upload: a PDF or PowerPoint with several pages/slides of clear text.
3. Have a fresh browser window (incognito) so no prior session interferes.

## The 5-minute flow

| Time | Step | What to click / do | What to show |
|------|------|--------------------|--------------|
| 0:00 | Sign in | Open the app. Click **Sign in**, enter email/password. | Signed-in workspace: rail (documents + topics), dock (Ask, Quiz, Gaps, Roadmap, Dashboard), top bar. |
| 0:30 | Upload | Click the upload drop zone in the left rail; select a PDF/PPTX. | Document card appears, status moves Uploading → Processing → Ready; toast "X is ready." |
| 0:45 | Topics extracted | Watch the Topics card in the left rail fill with extracted topics. | Topics appear one by one as extraction finishes ("Preparing your study material"). |
| 1:00 | Open notes | Click the first topic row. The Learn panel opens (left). | AI-generated notes: overview, key points, sections, definitions, examples, common mistakes, quick recap, each with source chips (Slide N / p. N). |
| 1:30 | Simple notes | Click **Explain simpler**, then **Show standard notes**. | Simplified variant; toggle back and forth. |
| 1:45 | Chat | Open the **Ask** dock tab. Ask: "What is the main idea of this document?" | Streaming answer with inline citations (Slide N / p. N). Ask a second question not covered by the text → honest "I don't have enough information…" answer. |
| 2:15 | Quiz | Open the **Quiz** dock tab. Generate a 5-question medium quiz on the first topic. | Questions stream in. Answer all, click **Submit**. |
| 2:45 | Results & diagnosis | Review results: score, per-question correct/wrong with correct answer + explanation + source chip. Click on a wrong question's misconception. | Diagnosis (conceptual/careless/gunclear/unclear), simpler explanation, follow-up question. Answer the follow-up → resolved. |
| 3:15 | Level change | Topic level badge in the topics rail changes as you answer (Foundation → Core → Challenge). | Topic dot color + level badge update; "Leveled up" toast. |
| 3:30 | Review | Click **Flashcards for this topic** in the Learn panel (or the Review button in the Next steps card). | Review start screen: due now / new cards / next due, topic filter. Click **Study new cards now**. |
| 4:00 | Review cards | Card 1 of N: front text large, **Show answer** (Space/Enter). Reveal → back text (cloze term highlighted in bold) → rate **Good**. Then rate **Easy** on a new card; then **Undo last rating** → card returns to its previous schedule. | Scheduling works: Good ≈ 1 day, Easy ≈ 3 days, Undo restores previous state. |
| 4:30 | Exam | Open the Dashboard → **Plan your exam** (or Next steps → Plan your exam). Create a 10-question mock exam across your topics. Start it; answer all questions; **Submit**. | Exam report: score, per-topic accuracy, weak sections, revise list, question-by-question review with correct answers and sources. |
| 4:45 | Dashboard | Open the **Dashboard** dock tab. | Score trend, topic accuracy heatmap, activity heatmap, Review card (N due / N new), 14-day forecast grid, recent exams. |
| 4:55 | Remove document | In the left rail documents card, click remove (×) on the document; confirm. | Document and all its rows/storage removed; toast "Removed X."; topics/flashcards cleared. |
| 5:00 | Done | Summarize: upload → ask → quiz → misdiagnosis → level up → review → exam → roadmap → remove. | Full student loop demonstrated. |

## Key talking points

- Everything is grounded in the uploaded document; answers cite slides/pages.
- Spaced repetition: flashcards schedule themselves (Forgot → 1 day, Good → 1–3 days, Easy → 3+ days), with Undo.
- Misconception diagnosis follows up on wrong answers and tracks resolution.
- Per-topic difficulty levels adapt as the student answers.
- Nothing auto-starts: every panel, review session, quiz, and exam requires an explicit click.
- No secrets in the browser bundle; every API route requires auth; users can only touch their own data (404 otherwise).
