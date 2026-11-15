import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseResponses, pseudonymize, scrubContacts, checkRequest, quoteIsInAnswer,
  reconcile, talkPartners, moveStudent, planText, LIMITS,
} from '../public/lib/core.js';

test('parses "Name: answer" lines', () => {
  const rows = parseResponses('Ana Lima: 3/5 is bigger\nBen: 3/8 because 8 is bigger');
  assert.deepEqual(rows, [
    { name: 'Ana Lima', text: '3/5 is bigger' },
    { name: 'Ben', text: '3/8 because 8 is bigger' },
  ]);
});

test('parses plain lines without names', () => {
  const rows = parseResponses('3/5 is bigger\n\n3/8');
  assert.deepEqual(rows.map((r) => r.name), ['', '']);
  assert.equal(rows.length, 2);
});

test('parses a Google Forms CSV export with quoted commas and newlines', () => {
  const csv = 'Timestamp,Email Address,Name,Which is bigger? Explain.\r\n'
    + '2026/11/16 9:01,a@x.org,Ana,"3/5, because fifths are bigger pieces"\r\n'
    + '2026/11/16 9:02,b@x.org,Ben,"3/8\nbecause 8 > 5"\r\n';
  const rows = parseResponses(csv);
  assert.deepEqual(rows, [
    { name: 'Ana', text: '3/5, because fifths are bigger pieces' },
    { name: 'Ben', text: '3/8 because 8 > 5' },
  ]);
});

test('names never reach the payload, even inside answers', () => {
  const { students, key, stats } = pseudonymize([
    { name: 'Ana Lima', text: 'I agree with ben, 3/5' },
    { name: 'Ben Ortiz', text: 'Ana said 3/8 but LIMA is wrong' },
  ]);
  const payload = JSON.stringify(students);
  for (const n of ['Ana', 'Lima', 'Ben', 'Ortiz', 'ben', 'LIMA']) assert.ok(!payload.includes(n), n);
  assert.equal(students[0].text, 'I agree with [name], 3/5');
  assert.equal(key.S01, 'Ana Lima');
  assert.equal(stats.namesScrubbed, 3);
});

test('name scrubbing does not eat words that only contain a name', () => {
  const { students } = pseudonymize([{ name: 'Al', text: 'Always halve all parts' }, { name: 'Bo', text: 'x' }]);
  assert.equal(students[0].text, 'Always halve all parts');
});

test('contact details are removed, arithmetic is kept', () => {
  const r = scrubContacts('mail me at kid@school.org or 010-1234-5678, see https://x.io; 3/8 = 0.375 and 12 - 4 = 8');
  assert.equal(r.text, 'mail me at [email] or [phone], see [link] 3/8 = 0.375 and 12 - 4 = 8');
  assert.equal(r.count, 3);
});

test('request check enforces limits and unique ids', () => {
  const ok = checkRequest({ question: 'Q', students: [{ sid: 'S01', text: 'a' }, { sid: 'S02', text: 'b' }] });
  assert.equal(ok.ok, true);
  assert.equal(checkRequest({ question: '', students: [] }).ok, false);
  assert.equal(checkRequest({ question: 'Q', students: [{ sid: 'S01', text: 'a' }, { sid: 'S01', text: 'b' }] }).ok, false);
  assert.equal(checkRequest({ question: 'Q', students: [{ sid: 'Ana', text: 'a' }, { sid: 'S02', text: 'b' }] }).ok, false);
  const many = Array.from({ length: LIMITS.maxStudents + 1 }, (_, i) => ({ sid: `S${String(i + 1).padStart(2, '0')}`, text: 'x' }));
  assert.equal(checkRequest({ question: 'Q', students: many }).ok, false);
  const long = checkRequest({ question: 'Q', students: [{ sid: 'S01', text: 'a'.repeat(LIMITS.maxAnswerChars + 1) }, { sid: 'S02', text: 'b' }] });
  assert.equal(long.ok, false);
});

test('server strips contact details again', () => {
  const r = checkRequest({ question: 'Q', students: [{ sid: 'S01', text: 'write to a@b.co' }, { sid: 'S02', text: 'b' }] });
  assert.equal(r.value.students[0].text, 'write to [email]');
});

test('quote check tolerates case, spacing and curly quotes, not paraphrase', () => {
  const answer = 'I think 3/8 is bigger because   8 is “bigger” than 5';
  assert.ok(quoteIsInAnswer('8 is "bigger" than 5', answer));
  assert.ok(quoteIsInAnswer('I THINK 3/8 is bigger', answer));
  assert.ok(!quoteIsInAnswer('eight is larger than five', answer));
  assert.ok(!quoteIsInAnswer('', answer));
  assert.ok(quoteIsInAnswer('8 ＞ 5', 'because 8 > 5'));
});

const students = [
  { sid: 'S01', text: '3/8 because 8 is bigger than 5' },
  { sid: 'S02', text: '3/8, eight is more' },
  { sid: 'S03', text: '3/5 because fifths are bigger pieces' },
  { sid: 'S04', text: 'idk' },
];

test('reconcile keeps every student exactly once and rejects made-up quotes', () => {
  const model = {
    groups: [
      { label: 'Bigger bottom number, bigger fraction', kind: 'misconception', why: 'w', reteach_move: 'm', check_question: 'c',
        members: [{ sid: 'S01', evidence: '8 is bigger than 5' }, { sid: 's02', evidence: 'eight is larger' }, { sid: 'S99', evidence: 'x' }] },
      { label: 'Fifths are bigger pieces', kind: 'correct', why: '', reteach_move: '', check_question: '',
        members: [{ sid: 'S03', evidence: 'fifths are bigger pieces' }, { sid: 'S01', evidence: '3/8' }] },
      { label: 'Empty', kind: 'partial', why: '', reteach_move: '', check_question: '', members: [] },
    ],
    notes: '',
  };
  const { groups, issues } = reconcile(model, students);
  const all = groups.flatMap((g) => g.members.map((m) => m.sid)).sort();
  assert.deepEqual(all, ['S01', 'S02', 'S03', 'S04']);
  assert.deepEqual(issues, { unknownIds: 1, duplicates: 1, quotesRejected: 1, unplaced: 1 });
  const mis = groups.find((g) => g.kind === 'misconception');
  assert.equal(mis.members.find((m) => m.sid === 'S02').quote, null);
  assert.equal(mis.members.find((m) => m.sid === 'S01').quote, '8 is bigger than 5');
  assert.ok(groups.some((g) => g.unplaced && g.members[0].sid === 'S04'));
  assert.ok(!groups.some((g) => g.label === 'Empty'));
  // misconceptions first, correct last
  assert.equal(groups[0].kind, 'misconception');
  assert.equal(groups[groups.length - 1].kind, 'correct');
});

test('reconcile survives garbage from the model', () => {
  const { groups, issues } = reconcile({ groups: 'nope' }, students);
  assert.equal(groups.length, 1);
  assert.equal(issues.unplaced, 4);
  const odd = reconcile({ groups: [{ kind: 'genius', members: [{ sid: 'S01', evidence: 3 }] }] }, students);
  assert.equal(odd.groups.find((g) => g.members.some((m) => m.sid === 'S01')).kind, 'unclear');
});

test('talk partners pair learners with correct answers in turn, and nothing without helpers', () => {
  const groups = [
    { id: 'g1', kind: 'misconception', members: [{ sid: 'S01' }, { sid: 'S02' }, { sid: 'S04' }] },
    { id: 'g2', kind: 'correct', members: [{ sid: 'S03' }, { sid: 'S05' }] },
    { id: 'g3', kind: 'unclear', members: [{ sid: 'S06' }] },
  ];
  assert.deepEqual(talkPartners(groups).map((p) => `${p.learner}-${p.helper}`), ['S01-S03', 'S02-S05', 'S04-S03']);
  assert.deepEqual(talkPartners(groups.filter((g) => g.kind !== 'correct')), []);
});

test('teacher can move a student; empty source groups disappear', () => {
  const groups = [
    { id: 'g1', kind: 'misconception', members: [{ sid: 'S01' }] },
    { id: 'g2', kind: 'correct', members: [{ sid: 'S03' }] },
  ];
  const next = moveStudent(groups, 'S01', 'g2');
  assert.equal(next.length, 1);
  assert.deepEqual(next[0].members.map((m) => m.sid), ['S03', 'S01']);
  assert.equal(next[0].members[1].movedByTeacher, true);
  assert.equal(moveStudent(groups, 'S77', 'g2'), groups);
});

test('plan text restores names locally', () => {
  const text = planText({
    question: 'Which is bigger?',
    groups: [{ id: 'g1', kind: 'correct', label: 'Fifths are bigger', why: '', move: 'Extend', check: '', members: [{ sid: 'S01' }] }],
    partners: [],
    key: { S01: 'Ana Lima' },
  });
  assert.match(text, /Students: Ana Lima/);
});

test('pseudonyms in model text turn back into names, locally', async () => {
  const { restoreNames } = await import('../public/lib/core.js');
  assert.equal(restoreNames('[S17] relies on [S02]; [S99] is unknown', { S17: 'Nora Haddad', S02: 'Liam Okafor' }),
    'Nora Haddad relies on Liam Okafor; [S99] is unknown');
  assert.equal(restoreNames('S17 stays', { S17: 'x' }), 'S17 stays');
});
