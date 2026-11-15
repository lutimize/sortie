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

// Splits one CSV line, honouring double quotes ("a, b" stays one cell).
export function splitCsvLine(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}

// Splits CSV text into records, keeping newlines that sit inside quotes.
function csvRecords(text) {
  const records = [];
  let cur = '';
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if ((ch === '\n') && !quoted) { records.push(cur); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) records.push(cur);
  return records.filter((r) => r.trim());
}

const NAME_HEADER = /^(name|student|student name|full name|first name|이름|학생|학생 이름)$/i;
const SKIP_HEADER = /^(timestamp|email|email address|score|타임스탬프|이메일)$/i;

// Accepts three shapes:
//   a Google Forms / spreadsheet CSV export (a header row with a name column),
//   "Name: answer" lines,
//   plain lines (one answer per line, no names).
// Returns [{ name, text }] in the order given.
export function parseResponses(raw) {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
  if (!text) return [];

  const records = csvRecords(text);
  const header = splitCsvLine(records[0]);
  const nameCol = header.findIndex((h) => NAME_HEADER.test(h));
  if (records.length > 1 && header.length > 1 && nameCol >= 0) {
    const answerCols = header
      .map((h, i) => i)
      .filter((i) => i !== nameCol && !SKIP_HEADER.test(header[i]));
    // The answer is the last free-text column (forms put the question last).
    const answerCol = answerCols[answerCols.length - 1];
    return records.slice(1)
      .map((r) => splitCsvLine(r))
      .map((cells) => ({ name: (cells[nameCol] || '').trim(), text: (cells[answerCol] || '').replace(/\s+/g, ' ').trim() }))
      .filter((r) => r.text);
  }

  return text.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/^([^:：]{1,40})[:：]\s*(.+)$/);
      if (m && !/\d\s*$/.test(m[1]) && m[1].trim().split(/\s+/).length <= 4) {
        return { name: m[1].trim(), text: m[2].trim() };
      }
      return { name: '', text: line };
    });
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

// Turns [{name,text}] into the payload that is sent, plus the local key that
// maps pseudonyms back to names. The key never leaves the browser.
export function pseudonymize(rows) {
  const names = rows.map((r) => r.name).filter(Boolean);
  // Every name token of 2+ letters, longest first, so "Ana Lima" goes before "Ana".
  const tokens = [...new Set(names.flatMap((n) => [n, ...n.split(/\s+/)]))]
    .filter((t) => t.length >= 2)
    .sort((a, b) => b.length - a.length);
  const nameRe = tokens.length
    ? new RegExp(`(?<![\\p{L}\\p{N}])(${tokens.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
    : null;

  let namesScrubbed = 0;
  let contactsScrubbed = 0;
  const key = {};
  const students = rows.map((r, i) => {
    const sid = pseudonym(i);
    key[sid] = r.name || `Student ${i + 1}`;
    let text = r.text.slice(0, LIMITS.maxAnswerChars);
    if (nameRe) text = text.replace(nameRe, () => { namesScrubbed++; return '[name]'; });
    const c = scrubContacts(text);
    contactsScrubbed += c.count;
    return { sid, text: c.text };
  });
  return { students, key, stats: { namesScrubbed, contactsScrubbed } };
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

// True when the quote appears in the answer (ignoring case, curly quotes and spacing).
export function quoteIsInAnswer(quote, answer) {
  const q = normalizeForMatch(quote).replace(/^["']+|["']+$/g, '').replace(/^\.+|\.+$/g, '').trim();
  if (q.length < 2) return false;
  return normalizeForMatch(answer).includes(q);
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
      const verified = quote ? quoteIsInAnswer(quote, byId.get(sid)) : false;
      if (quote && !verified) issues.quotesRejected++;
      members.push({ sid, quote: verified ? quote : null });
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

// The model refers to students by pseudonym ("S17 relies on a classmate").
// In the browser, put the real names back for the teacher. Unknown ids stay as they are.
export function restoreNames(text, key) {
  return String(text ?? '').replace(/\bS\d{2,3}\b/g, (sid) => key?.[sid] ?? sid);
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
