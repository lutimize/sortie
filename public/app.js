import {
  parseResponses, pseudonymize, talkPartners, moveStudent, planText, restoreNames, LIMITS,
} from './lib/core.js';

const SAMPLES = ['fractions', 'falling', 'tree-mass'];
const KIND_TEXT = {
  misconception: 'Misconception',
  partial: 'On the way',
  correct: 'Sound reasoning',
  unclear: 'Needs a closer look',
};

const $ = (id) => document.getElementById(id);
const els = {
  form: $('form'), question: $('question'), answerKey: $('answerKey'), answers: $('answers'),
  csv: $('csv'), samples: $('samples'), privacyLine: $('privacy-line'), payload: $('payload'),
  error: $('form-error'), sort: $('sort'), body: $('results-body'),
};

const state = {
  samples: {},
  activeSample: null,
  prepared: null,      // { students, key, stats, question, answerKey }
  result: null,        // { groups, partners, issues, notes, meta, question, payloadSig, key, answers }
};

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM, allowed under the strict CSP
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const icon = (name) => h('i', { class: `ph ph-${name}`, 'aria-hidden': 'true' });

// ---------- Preparing the payload (all local) ----------

function prepare() {
  const all = parseResponses(els.answers.value);
  const { students, key, stats, scrub } = pseudonymize(all.slice(0, LIMITS.maxStudents));
  // Roster names typed into the question or the answer key are blanked too.
  const q = scrub(els.question.value.trim());
  const k = scrub(els.answerKey.value.trim());
  stats.namesScrubbed += q.count + k.count;
  state.prepared = { students, key, stats, question: q.text, answerKey: k.text, total: all.length };
  renderPrivacy();
  markStale();
}

function signature(p) {
  return JSON.stringify([p.question, p.answerKey, p.students]);
}

function renderPrivacy() {
  const p = state.prepared;
  if (!p || !p.students.length) {
    els.privacyLine.textContent = 'Add answers to see what would be sent.';
    els.payload.textContent = '';
    return;
  }
  const n = p.students.length;
  const parts = [`${n} answer${n === 1 ? '' : 's'}, sent as S01-${p.students[n - 1].sid}`];
  if (p.stats.namesScrubbed) parts.push(`${p.stats.namesScrubbed} name${p.stats.namesScrubbed === 1 ? '' : 's'} blanked inside answers`);
  if (p.stats.contactsScrubbed) parts.push(`${p.stats.contactsScrubbed} contact detail${p.stats.contactsScrubbed === 1 ? '' : 's'} removed`);
  if (p.total > LIMITS.maxStudents) parts.push(`only the first ${LIMITS.maxStudents} are used`);
  els.privacyLine.textContent = parts.join('. ') + '.';
  els.payload.textContent = JSON.stringify(
    { question: p.question, answerKey: p.answerKey || undefined, students: p.students }, null, 2);
}

function markStale() {
  const note = document.querySelector('[data-stale]');
  if (!note || !state.result) return;
  note.hidden = signature(state.prepared) === state.result.payloadSig;
}

// ---------- Samples ----------

async function loadSampleList() {
  for (const id of SAMPLES) {
    try {
      const res = await fetch(`/samples/${id}.json`);
      if (!res.ok) continue;
      const s = await res.json();
      state.samples[id] = s;
      els.samples.append(h('button', {
        class: 'sample', type: 'button', 'aria-pressed': 'false', 'data-id': id,
        onclick: () => useSample(id),
      }, h('span', {}, s.title), h('small', {}, s.subject)));
    } catch { /* a missing sample simply is not offered */ }
  }
}

async function useSample(id) {
  const s = state.samples[id];
  if (!s) return;
  state.activeSample = id;
  for (const b of els.samples.querySelectorAll('.sample')) b.setAttribute('aria-pressed', String(b.dataset.id === id));
  els.question.value = s.question;
  els.answerKey.value = s.answerKey || '';
  els.answers.value = s.responses;
  hideError();
  prepare();
  // Show the saved real run for this sample at once, if there is one.
  try {
    const res = await fetch(`/samples/${id}.result.json`);
    if (res.ok) {
      const saved = await res.json();
      showResult(saved);
      return;
    }
  } catch { /* fall through to a live run */ }
  sort();
}

// ---------- Sorting ----------

function showError(msg) {
  els.error.textContent = msg;
  els.error.hidden = false;
}
function hideError() { els.error.hidden = true; }

async function sort() {
  const p = state.prepared;
  hideError();
  if (!p?.question) return showError('Add the exit-ticket question.');
  if (!p.students || p.students.length < 2) return showError('Add at least two answers.');
  els.sort.disabled = true;
  els.sort.querySelector('span').textContent = 'Sorting';
  renderLoading(p.students.length);
  const box = $('results').getBoundingClientRect();
  if (box.top < 0 || box.top > innerHeight - 120) $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const res = await fetch('/api/sort', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: p.question, answerKey: p.answerKey, students: p.students }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `The server answered ${res.status}.`);
    showResult(data, p);
  } catch (err) {
    renderError(err.message || 'Could not reach the server.');
  } finally {
    els.sort.disabled = false;
    els.sort.querySelector('span').textContent = 'Sort answers';
  }
}

function showResult(data, p = state.prepared) {
  // Snapshot what was sorted; later edits do not change these.
  state.result = {
    ...data,
    question: p.question,
    key: { ...p.key },
    answers: Object.fromEntries(p.students.map((s) => [s.sid, s.text])),
    payloadSig: signature(p),
  };
  renderResult();
  // On one-column layouts the results sit below the form; bring them into view.
  if (matchMedia('(max-width: 960px)').matches) $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- Rendering ----------

function renderEmpty() {
  els.body.replaceChildren($('tpl-empty').content.cloneNode(true));
}

function renderLoading(n) {
  els.body.replaceChildren(h('div', { class: 'skeleton', 'aria-busy': 'true' },
    h('p', { class: 'loading-note' }, `Reading ${n} answers. This usually takes 10 to 25 seconds.`),
    h('div', { class: 'sk sk-title' }), h('div', { class: 'sk sk-bar' }),
    h('div', { class: 'sk sk-card' }), h('div', { class: 'sk sk-card' }), h('div', { class: 'sk sk-card' })));
}

function renderError(msg) {
  els.body.replaceChildren(h('div', { class: 'error-box', role: 'alert' },
    icon('warning-circle'), h('p', {}, msg),
    h('button', { class: 'ghost', type: 'button', onclick: sort }, icon('arrow-clockwise'), 'Try again')));
}

function fmtDate(iso) {
  try { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }
  catch { return ''; }
}

function renderResult() {
  const r = state.result;
  const name = (sid) => r.key[sid] || sid;
  const total = r.groups.reduce((n, g) => n + g.members.length, 0);
  const quotes = r.groups.flatMap((g) => g.members).filter((m) => m.quote).length;

  const meta = h('div', { class: 'res-meta' },
    h('span', {}, icon('users-three'), ` ${total} students, ${r.groups.length} groups`),
    r.meta?.model ? h('span', {}, `Sorted by ${r.meta.model}${r.meta.ms ? ` in ${(r.meta.ms / 1000).toFixed(1)} s` : ''}`) : null,
    r.meta?.saved ? h('span', { class: 'saved-tag' }, `Saved real run, ${fmtDate(r.meta.at)}`) : null,
    r.meta?.saved ? h('button', { class: 'ghost', type: 'button', onclick: sort }, icon('arrow-clockwise'), 'Run it live') : null);

  const bar = h('div', { class: 'map-bar', role: 'list', 'aria-label': 'Class at a glance' },
    r.groups.map((g) => h('button', {
      class: `seg k-${g.kind}`, type: 'button', role: 'listitem',
      style: `flex: ${g.members.length} 1 0`,
      title: `${g.label} (${g.members.length})`,
      'aria-label': `${g.label}: ${g.members.length} students`,
      onclick: () => document.getElementById(g.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    }, g.members.length)));
  const kindsPresent = [...new Set(r.groups.map((g) => g.kind))];
  const legend = h('div', { class: 'legend' }, kindsPresent.map((k) => h('span', { class: `k-${k}` }, KIND_TEXT[k])));

  const i = r.issues || {};
  const checks = h('div', { class: 'checks' },
    h('span', {}, icon('seal-check'), `Every student placed once`),
    h('span', {}, icon('quotes'), `${quotes} of ${total} quotes found word for word in the student's answer`),
    i.unplaced ? h('span', { class: 'warn' }, icon('warning-circle'), `${i.unplaced} not placed by the model`) : null,
    i.quotesRejected ? h('span', { class: 'warn' }, icon('warning-circle'), `${i.quotesRejected} quote${i.quotesRejected === 1 ? '' : 's'} rejected`) : null);

  const stale = h('p', { class: 'note stale', 'data-stale': '', hidden: true },
    'The answers on the left have changed since this sort. Press Sort answers to update.');

  const groupEls = r.groups.map((g, gi) => renderGroup(g, gi, name));

  const partners = r.partners?.length ? h('section', { class: 'partners', 'aria-labelledby': 'pairs-title' },
    h('h3', { id: 'pairs-title' }, 'Talk partners for tomorrow'),
    h('p', { class: 'sub' }, 'Each student in a misconception or on-the-way group is paired, in turn, with a student whose reasoning was sound. Plain rule, no AI.'),
    h('ul', { class: 'pairs' }, r.partners.map((p) => h('li', {}, name(p.learner), icon('arrows-left-right'), name(p.helper))))) : null;

  const actions = h('div', { class: 'actions' },
    h('button', { class: 'ghost', type: 'button', onclick: copyPlan }, icon('copy'), h('span', {}, 'Copy plan')),
    h('button', { class: 'ghost', type: 'button', onclick: () => window.print() }, icon('printer'), 'Print'));

  els.body.replaceChildren(
    h('div', { class: 'res-head' }, h('p', { class: 'res-q' }, r.question), meta),
    stale,
    h('div', { class: 'map' }, bar, legend),
    checks,
    r.notes ? h('p', { class: 'note' }, restoreNames(r.notes, r.key)) : null,
    h('div', { class: 'groups' }, groupEls),
    partners,
    actions,
  );
  markStale();
}

function renderGroup(g, gi, name) {
  const r = state.result;
  const options = r.groups.map((o) => h('option', { value: o.id, selected: o.id === g.id }, o.label));
  return h('article', { class: 'group', id: g.id, style: `--i:${gi}` },
    h('div', { class: 'group-head' },
      h('span', { class: `kind k-${g.kind}` }, KIND_TEXT[g.kind]),
      h('h3', { class: 'group-label' }, g.label),
      h('span', { class: 'count' }, `${g.members.length} student${g.members.length === 1 ? '' : 's'}`)),
    g.why ? h('p', { class: 'why' }, restoreNames(g.why, r.key)) : null,
    (g.move || g.check) ? h('div', { class: 'plan' },
      g.move ? h('div', {}, h('h4', {}, icon('chalkboard-teacher'), g.kind === 'correct' ? 'Stretch' : 'Five minutes tomorrow'), h('p', {}, restoreNames(g.move, r.key))) : null,
      g.check ? h('div', {}, h('h4', {}, icon('question'), 'Check question'), h('p', {}, restoreNames(g.check, r.key))) : null) : null,
    h('ul', { class: 'members' }, g.members.map((m) => h('li', { class: 'member' },
      h('div', { class: 'member-top' },
        h('span', { class: 'member-name', title: name(m.sid) }, name(m.sid), h('small', {}, m.sid)),
        h('select', {
          class: 'move', 'aria-label': `Move ${name(m.sid)} to another group`,
          onchange: (e) => move(m.sid, e.target.value),
        }, options.map((o) => o.cloneNode(true)))),
      m.quote
        ? h('q', {}, m.quote)
        : h('span', { class: 'raw' }, clip(r.answers[m.sid] || ''), ' ', h('span', { class: 'flag' }, 'full answer, no exact quote')),
      m.movedByTeacher ? h('span', { class: 'moved' }, 'moved by you') : null))));
}

function clip(t, n = 160) { return t.length > n ? `${t.slice(0, n - 1)}…` : t; }

function move(sid, toId) {
  const r = state.result;
  r.groups = moveStudent(r.groups, sid, toId);
  r.partners = talkPartners(r.groups);
  renderResult();
}

async function copyPlan(e) {
  const r = state.result;
  const text = planText({ question: r.question, groups: r.groups, partners: r.partners || [], key: r.key });
  const label = e.currentTarget.querySelector('span');
  try {
    await navigator.clipboard.writeText(text);
    label.textContent = 'Copied';
  } catch {
    label.textContent = 'Copy failed';
  }
  setTimeout(() => { label.textContent = 'Copy plan'; }, 1800);
}

// ---------- Wiring ----------

for (const el of [els.question, els.answerKey, els.answers]) el.addEventListener('input', prepare);
els.form.addEventListener('submit', (e) => { e.preventDefault(); sort(); });
els.csv.addEventListener('change', async () => {
  const file = els.csv.files?.[0];
  if (!file) return;
  if (file.size > 512 * 1024) return showError('That file is too large. Export only the answer column.');
  els.answers.value = await file.text();
  els.csv.value = '';
  prepare();
});

renderEmpty();
prepare();
loadSampleList().then(() => {
  const want = new URLSearchParams(location.search).get('sample');
  if (want && state.samples[want]) useSample(want);
});
