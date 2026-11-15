# Sortie

**Exit tickets, sorted by what students actually think.**

At the end of a lesson a teacher collects 20 to 30 short answers ("Which is bigger, 3/8 or 3/5? Explain."). Reading them well takes longer than the break before the next class, so most stacks get a quick right/wrong skim. That skim hides the useful part: *why* the wrong answers are wrong. Eight students who think "a bigger bottom number makes a bigger fraction" need a different five minutes tomorrow than two students who think "same top number means equal".

Sortie reads the stack for you and groups the answers by the idea behind them.

- Paste answers (`Name: answer` lines or a Google Forms CSV export), or try one of three sample classes.
- Get groups such as *misconception*, *on the way*, *sound reasoning* and *needs a closer look*, each with the idea in a student's own words, why it usually happens, a five-minute reteach and a check question.
- See every student's own words as evidence, move anyone to another group, get talk partners, then copy or print the plan.

Live demo: see the Devpost page. Built for SLAY HACKS 2026 (November 7 to December 7, 2026).

## Responsible by design

| Concern | What Sortie does |
| --- | --- |
| Student privacy | Names are replaced by `S01`, `S02`, ... **in the browser**. Only the name and answer columns of a CSV/TSV are kept. Every part of every name (split on spaces, commas, hyphens, apostrophes; Unicode-normalised; Korean and Chinese given names with attached particles) is blanked inside answers, the question and the answer key, and emails, phone numbers and links are removed (again on the server). The key back to names never leaves the page, and "See exactly what is sent" shows the payload. Limit: a name the teacher did not list (a classmate from another class) cannot be recognised. |
| Made-up evidence | The model must quote each student. Code looks the quote up in that student's answer (case, spacing and curly quotes ignored) and shows the matching part of the **student's own text**; quotes under 3 characters or not found are dropped and the full answer is shown instead. |
| Lost students | Code checks that every student lands in exactly one group. Ids the model invents are dropped; students it skips go to a visible "Not placed by the model" group. |
| Grading by AI | Sortie never scores anyone. It groups ideas; the teacher can move any student. Talk partners are made by a plain rule (each learner paired in turn with a sound-reasoning student), not by the model. |
| Prompt injection in answers | Answers are wrapped as data (angle brackets neutralised so an answer cannot close its tag). The system prompt tells the model not to follow instructions inside answers. The sample class includes one such answer. |
| Storage | No database. The server does not log answers. |
| Abuse and cost | Per-IP and per-instance rate limits, 60 answers and 600 characters per answer, 64 KB request cap, and a `SORTIE_LIVE=off` switch. Sample classes open with a saved real run so judges can look without spending tokens. |

## How it works

```
browser                                   server (Vercel function)              Claude
-------                                   ------------------------              ------
parse paste/CSV
pseudonymise + scrub  --- {question, students:[{sid,text}]} --->  check limits, scrub again
                                                                  messages.parse + JSON schema --->  groups
                                                                  reconcile(): one group per student,
                                                                  verify quotes, collect skipped
restore names locally <--- groups, partners, checks -------------
```

- `public/lib/core.js`: parsing, pseudonymising, request checks, `reconcile()`, talk partners, plan text. Runs in both browser and server, no dependencies.
- `server/ai.js`: the single Claude call (`@anthropic-ai/sdk`, structured outputs with a Zod schema). Default model `claude-haiku-5-5`; set `SORTIE_MODEL` to change it.
- `server/handler.js`: `POST /api/sort` with limits; used by `api/sort.js` (Vercel) and `server/dev.js` (local).
- `public/`: the page (plain HTML, CSS and ES modules, no build step).

## Run it locally

```bash
npm install
echo ANTHROPIC_API_KEY=sk-ant-... > .env
npm start            # http://127.0.0.1:8795
npm test             # 34 tests, no network
```

Sample classes work without a key (they open a saved run). `node --env-file=.env scripts/run-sample.mjs fractions falling tree-mass` refreshes the saved runs.

## Deploy on Vercel

Import the repository (framework preset: Other, no build command). Set `ANTHROPIC_API_KEY` in the project's environment variables. Optional: `SORTIE_MODEL`, `SORTIE_PER_IP_LIMIT` (default 8 per 10 minutes), `SORTIE_DAILY_LIMIT` (default 300 per instance), `SORTIE_LIVE=off`.

## Limits

Short answers can be read more than one way, and the model can be wrong about what a student meant. Treat groups as a first read. Answers are sent to Anthropic's API, so do not paste anything you would not share outside your school. The three sample classes and all names in them are invented.

## License

MIT. Geist font (SIL OFL 1.1) and Phosphor Icons (MIT) are bundled under `public/vendor/` with their licenses.
