// Shared, dependency-free logic. Runs in the browser (privacy steps) and on the
// server (limits and checks on what the model returns). No network, no AI here.

export const LIMITS = Object.freeze({
  maxStudents: 60,
  maxAnswerChars: 600,
  maxQuestionChars: 600,
  maxKeyChars: 600,
});

export const KINDS = Object.freeze(['misconception', 'partial', 'correct', 'unclear']);

// ---------- 1. Reading what the teacher pasted ----------

// Splits text into records and cells. A double quote opens a quoted cell only at
// the start of a cell (so `12" long` stays literal); "" inside quotes is a quote.
export function splitTable(text, delim) {
  const rows = [];
  let row = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"' && cur.trim() === '') { quoted = true; cur = ''; }
    else if (ch === delim) { row.push(cur.trim()); cur = ''; }
    else if (ch === '\n') { row.push(cur.trim()); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  row.push(cur.trim());
  rows.push(row);
  return rows.filter((r) => r.some((c) => c));
}

// Kept for callers that split a single CSV line.
export function splitCsvLine(line) {
  return splitTable(String(line), ',')[0] || [''];
}

// A header cell that names the student: "Name", "Last name", "What is your name?", "이름".
// Long headers are questions ("Name the three states of matter"), not name columns.
const isNameHeader = (h) => {
  const s = h.trim();
  return (s.length <= 25 && /name|이름|성명|student|학생/i.test(s)) || /your name|이름을/i.test(s);
};
const isSkipHeader = (h) => /^(timestamp|time|date|email|email address|score|points|grade|타임스탬프|이메일|점수)$/i.test(h.trim());

export const BLANK = '(no answer)';

const answerText = (t) => (t || '').replace(/\s+/g, ' ').trim() || BLANK;

function parseTable(rows, delim) {
  const header = rows[0];
  const hasHeader = header.some((h) => isNameHeader(h) || isSkipHeader(h));
  if (!hasHeader) {
    // Headerless paste from a spreadsheet: first column is the name, last is the answer.
    return rows.map((r) => ({ name: r.length > 1 ? r[0] : '', text: answerText(r[r.length - 1]) }));
  }
  const nameCols = header.map((h, i) => i).filter((i) => isNameHeader(header[i]));
  const answerCols = header.map((h, i) => i).filter((i) => !nameCols.includes(i) && !isSkipHeader(header[i]));
  if (!answerCols.length) return null;
  const answerCol = answerCols[answerCols.length - 1]; // forms put the question last
  // If the answer is the last column, take each row's last cell: a header with an unquoted
  // comma (or a ragged export) shifts the count, and the name columns come before it.
  const pick = (cells) => (answerCol === header.length - 1 ? cells[cells.length - 1] : cells[answerCol]);
  // Only the name and the answer are kept; every other column (emails, other questions) is dropped here.
  return rows.slice(1)
    .map((cells) => ({
      name: nameCols.map((i) => cells[i] || '').filter(Boolean).join(' ').trim(),
      text: answerText(pick(cells)),
    }))
    .filter((r) => r.name || r.text !== BLANK);
}

const NAME_LINE = /^([^:：\n]{1,60})[:：]\s*(.*)$/;
function nameLine(line) {
  const m = line.match(NAME_LINE);
  if (!m) return null;
  const name = m[1].trim();
  if (!name || /\d\s*$/.test(name) || name.split(/\s+/).length > 6) return null;
  return { name, text: answerText(m[2]) };
}

// Accepts:
//   a Google Forms / spreadsheet export, comma- or tab-separated, with a header row,
//   rows copied from a spreadsheet without a header (Name<TAB>answer),
//   "Name: answer" lines (used only when most lines look like that),
//   plain lines (one answer per line, no names).
// Returns [{ name, text }] in the order given. Text is NFC-normalised with straight apostrophes.
export function parseResponses(raw) {
  const text = String(raw ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[‘’ʼ]/g, "'")
    .trim();
  if (!text) return [];

  const firstLine = text.split('\n')[0];
  const delim = firstLine.includes('\t') ? '\t' : ',';
  const rows = splitTable(text, delim);
  if (rows.length && rows[0].length >= 2) {
    // A first row that looks like a header means a table, even if the column counts vary:
    // falling back to plain lines would send whole rows, names included.
    const headerLike = rows[0].some((h) => isNameHeader(h) || isSkipHeader(h));
    if (delim === '\t' || headerLike) {
      const parsed = parseTable(rows, delim);
      if (parsed) return parsed;
    }
  }

  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const named = lines.map(nameLine);
  const share = named.filter(Boolean).length / lines.length;
  if (share >= 0.6) return lines.map((l, i) => named[i] || { name: '', text: answerText(l) });
  return lines.map((l) => ({ name: '', text: answerText(l) }));
}

// ---------- 2. Privacy: what leaves the browser ----------

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const PHONE = /(\+?\d[\d\s().-]{7,}\d)/g;
const URL_RE = /\bhttps?:\/\/\S+/gi;

// Removes contact details that should never go to a model.
export function scrubContacts(text) {
  let count = 0;
  const out = String(text)
    .replace(EMAIL, () => { count++; return '[email]'; })
    .replace(URL_RE, () => { count++; return '[link]'; })
    .replace(PHONE, (m) => {
      // Keep plain arithmetic like "3/8 = 0.375" or "12 - 4 = 8": phones have 8+ digits.
      if (m.replace(/\D/g, '').length < 8) return m;
      count++;
      return '[phone]';
    });
  return { text: out, count };
}

export function pseudonym(i) {
  return `S${String(i + 1).padStart(2, '0')}`;
}

const CJK = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

// Every piece of every name that could identify a student inside an answer.
export function nameTokens(names) {
  const out = new Set();
  for (const raw of names) {
    const n = String(raw).normalize('NFC').replace(/[‘’ʼ]/g, "'").trim();
    if (!n) continue;
    out.add(n);
    for (const part of n.split(/[\s,\-'.]+/)) out.add(part);
    // Korean/Chinese names are written without a space: 김민준 is also called 민준.
    if (/^[\p{Script=Hangul}\p{Script=Han}]{3,4}$/u.test(n)) out.add(n.slice(1));
  }
  return [...out].filter((t) => [...t].length >= 2).sort((a, b) => b.length - a.length);
}

// Builds a function that blanks every roster name (and name part) in a text.
// Latin-script parts must stand alone (so "Al" does not hit "Always"); Korean and
// Chinese parts match anywhere, because particles attach to them (민준이가).
export function makeNameScrubber(names) {
  const tokens = nameTokens(names);
  if (!tokens.length) return (text) => ({ text: String(text), count: 0 });
  const parts = tokens.map((t) => (CJK.test(t)
    ? escapeRegExp(t)
    : `(?<![\\p{L}\\p{N}])${escapeRegExp(t)}(?![\\p{L}\\p{N}])`));
  const re = new RegExp(parts.join('|'), 'giu');
  return (text) => {
    let count = 0;
    const out = String(text).normalize('NFC').replace(/[‘’ʼ]/g, "'")
      .replace(re, () => { count++; return '[name]'; });
    return { text: out, count };
  };
}

// Turns [{name,text}] into the payload that is sent, plus the local key that
// maps pseudonyms back to names. The key never leaves the browser.
// `scrub` is returned too, so the question and answer key can be cleaned the same way.
export function pseudonymize(rows) {
  const scrub = makeNameScrubber(rows.map((r) => r.name).filter(Boolean));
  let namesScrubbed = 0;
  let contactsScrubbed = 0;
  const key = {};
  const students = rows.map((r, i) => {
    const sid = pseudonym(i);
    key[sid] = r.name || `Student ${i + 1}`;
    const n = scrub(r.text.slice(0, LIMITS.maxAnswerChars));
    namesScrubbed += n.count;
    const c = scrubContacts(n.text);
    contactsScrubbed += c.count;
    return { sid, text: c.text };
  });
  return { students, key, stats: { namesScrubbed, contactsScrubbed }, scrub };
}

// Checks a request body on the server. Returns { ok, error, value }.
export function checkRequest(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Send JSON.' };
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  const key = typeof body.answerKey === 'string' ? body.answerKey.trim() : '';
  if (!question) return { ok: false, error: 'Add the exit-ticket question.' };
  if (question.length > LIMITS.maxQuestionChars) return { ok: false, error: 'The question is too long.' };
  if (key.length > LIMITS.maxKeyChars) return { ok: false, error: 'The answer key is too long.' };
  if (!Array.isArray(body.students) || body.students.length < 2) return { ok: false, error: 'Add at least two answers.' };
  if (body.students.length > LIMITS.maxStudents) return { ok: false, error: `Up to ${LIMITS.maxStudents} answers at a time.` };
  const seen = new Set();
  const students = [];
  for (const s of body.students) {
    if (!s || typeof s.sid !== 'string' || !/^S\d{2,3}$/.test(s.sid) || seen.has(s.sid)) {
      return { ok: false, error: 'Each answer needs a unique id like S01.' };
    }
    if (typeof s.text !== 'string' || !s.text.trim()) return { ok: false, error: `Answer ${s.sid} is empty.` };
    if (s.text.length > LIMITS.maxAnswerChars) return { ok: false, error: `Answer ${s.sid} is too long.` };
    seen.add(s.sid);
    // Second line of defence: contact details are removed again on the server.
    students.push({ sid: s.sid, text: scrubContacts(s.text.trim()).text });
  }
  return { ok: true, value: { question: scrubContacts(question).text, answerKey: scrubContacts(key).text, students } };
}

// ---------- 3. Checking what the model returned ----------

export function normalizeForMatch(s) {
  return String(s)
    .toLowerCase()
    .replace(/[‘’‛`´]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/＜/g, '<')
    .replace(/＞/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

// Finds the model's quote inside the student's answer, ignoring case, curly quotes and
// spacing, and returns that part of the ANSWER itself (so what is shown is the student's
// own text, not the model's copy). Returns null when it is not there or is under 3 characters.
export function findQuote(quote, answer) {
  const q = normalizeForMatch(quote).replace(/^["']+|["']+$/g, '').replace(/^\.+|\.+$/g, '').trim();
  if (q.length < 3) return null;
  // Normalise the answer character by character, remembering where each character came from.
  const src = String(answer);
  let norm = '';
  const from = [];
  for (let i = 0; i < src.length; i++) {
    const ch = normalizeForMatch(src[i]) || (/\s/.test(src[i]) ? ' ' : '');
    if (!ch) continue;
    if (ch === ' ' && (norm === '' || norm.endsWith(' '))) continue;
    for (const c of ch) { norm += c; from.push(i); }
  }
  const at = norm.indexOf(q);
  if (at < 0) return null;
  return src.slice(from[at], from[at + q.length - 1] + 1);
}

export function quoteIsInAnswer(quote, answer) {
  return findQuote(quote, answer) !== null;
}

const KIND_ORDER = { misconception: 0, partial: 1, unclear: 2, correct: 3 };

// Takes the model's grouping and the answers that were sent, and returns a
// grouping the page can trust:
//   - every student appears exactly once;
//   - ids the model invented are dropped;
//   - a quote is kept only if it is really in that student's answer;
//   - students the model left out go to a "Not placed by the model" group.
export function reconcile(model, students) {
  const byId = new Map(students.map((s) => [s.sid, s.text]));
  const placed = new Set();
  const issues = { unknownIds: 0, duplicates: 0, quotesRejected: 0, unplaced: 0 };

  const groups = [];
  for (const g of Array.isArray(model?.groups) ? model.groups : []) {
    const kind = KINDS.includes(g?.kind) ? g.kind : 'unclear';
    const members = [];
    for (const m of Array.isArray(g?.members) ? g.members : []) {
      const sid = String(m?.sid ?? '').trim().toUpperCase();
      if (!byId.has(sid)) { issues.unknownIds++; continue; }
      if (placed.has(sid)) { issues.duplicates++; continue; }
      placed.add(sid);
      const quote = typeof m?.evidence === 'string' ? m.evidence.trim() : '';
      // Show the student's own text that matched, never the model's copy of it.
      const found = quote ? findQuote(quote, byId.get(sid)) : null;
      if (quote && !found) issues.quotesRejected++;
      members.push({ sid, quote: found });
    }
    if (!members.length) continue;
    groups.push({
      id: `g${groups.length + 1}`,
      kind,
      label: String(g?.label ?? '').trim().slice(0, 140) || 'Unnamed group',
      why: String(g?.why ?? '').trim().slice(0, 600),
      move: String(g?.reteach_move ?? '').trim().slice(0, 600),
      check: String(g?.check_question ?? '').trim().slice(0, 400),
      members,
    });
  }

  const missing = students.filter((s) => !placed.has(s.sid));
  if (missing.length) {
    issues.unplaced = missing.length;
    groups.push({
      id: `g${groups.length + 1}`,
      kind: 'unclear',
      label: 'Not placed by the model',
      why: 'The model did not put these answers in any group. Read them yourself.',
      move: '',
      check: '',
      members: missing.map((s) => ({ sid: s.sid, quote: null })),
      unplaced: true,
    });
  }

  groups.sort((a, b) =>
    (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || (b.members.length - a.members.length));
  return { groups, issues, notes: String(model?.notes ?? '').trim().slice(0, 600) };
}

// Talk partners: each student holding a misconception or a partial idea is paired
// with a student whose answer was sorted as correct, in turn. Plain code, no AI:
// the teacher can see exactly how pairs were made.
export function talkPartners(groups) {
  const helpers = groups.filter((g) => g.kind === 'correct').flatMap((g) => g.members.map((m) => m.sid));
  if (!helpers.length) return [];
  const learners = groups
    .filter((g) => g.kind === 'misconception' || g.kind === 'partial')
    .flatMap((g) => g.members.map((m) => ({ sid: m.sid, group: g.id })));
  return learners.map((l, i) => ({ learner: l.sid, helper: helpers[i % helpers.length], group: l.group }));
}

// Moves one student to another group (the teacher's override).
export function moveStudent(groups, sid, toGroupId) {
  let moved = null;
  const next = groups.map((g) => {
    const keep = g.members.filter((m) => {
      if (m.sid === sid) { moved = m; return false; }
      return true;
    });
    return { ...g, members: keep };
  });
  if (!moved) return groups;
  return next
    .map((g) => (g.id === toGroupId ? { ...g, members: [...g.members, { ...moved, movedByTeacher: true }] } : g))
    .filter((g) => g.members.length || g.id === toGroupId);
}

// The model is told to write student ids in brackets ("[S17] relies on a classmate").
// In the browser, put the real names back for the teacher. Only the bracketed form is
// replaced, so an "S12" that is part of a student's own words (a bus route) stays as it is.
export function restoreNames(text, key) {
  return String(text ?? '').replace(/\[(S\d{2,3})\]/g, (m, sid) => key?.[sid] ?? m);
}

// Plain-text plan for tomorrow, with real names restored locally.
export function planText({ question, groups, partners, key }) {
  const name = (sid) => key?.[sid] || sid;
  groups = groups.map((g) => ({
    ...g, why: restoreNames(g.why, key), move: restoreNames(g.move, key), check: restoreNames(g.check, key),
  }));
  const lines = [`Exit ticket: ${question}`, ''];
  for (const g of groups) {
    lines.push(`${g.label} (${g.members.length}) [${g.kind}]`);
    if (g.why) lines.push(`  Why: ${g.why}`);
    if (g.move) lines.push(`  Tomorrow: ${g.move}`);
    if (g.check) lines.push(`  Check: ${g.check}`);
    lines.push(`  Students: ${g.members.map((m) => name(m.sid)).join(', ')}`);
    lines.push('');
  }
  if (partners.length) {
    lines.push('Talk partners');
    for (const p of partners) lines.push(`  ${name(p.learner)} + ${name(p.helper)}`);
  }
  return lines.join('\n').trim();
}
