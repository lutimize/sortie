// Regression tests for the adversarial review of 2026-11-16 (names leaking, lost students,
// quotes, limits). Each test names the finding it covers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseResponses, pseudonymize, makeNameScrubber, findQuote, reconcile, restoreNames, BLANK,
} from '../public/lib/core.js';

const sent = (raw) => JSON.stringify(pseudonymize(parseResponses(raw)).students);
const leaks = (payload, words) => words.filter((w) => payload.toLowerCase().includes(w.toLowerCase()));

test('#1 Forms export whose name header is a question still finds the name column', () => {
  const csv = 'Timestamp,What is your name?,Which is bigger, 3/8 or 3/5? Explain.\n'
    + '2026/11/16 9:12:33,Ana Lima,"because 3 is less, Lima said"\n'
    + '2026/11/16 9:13:01,Ben Cole,3/8';
  const rows = parseResponses(csv);
  assert.deepEqual(rows.map((r) => r.name), ['Ana Lima', 'Ben Cole']);
  assert.deepEqual(leaks(sent(csv), ['Ana', 'Lima', 'Ben', 'Cole', '2026/11/16']), []);
});

test('#1 a header row is never sent as a student', () => {
  const csv = 'Timestamp,Your name,Answer\n2026/11/16 9:12:33,Ana Lima,because\n2026/11/16 9:12:40,Ben Cole,idk';
  assert.equal(parseResponses(csv).length, 2);
});

test('#2 rows copied from a spreadsheet (tab separated, no header) keep names out', () => {
  const tsv = 'Ana Lima\tbecause 3 is less\nBen Cole\t3/8';
  assert.deepEqual(parseResponses(tsv), [{ name: 'Ana Lima', text: 'because 3 is less' }, { name: 'Ben Cole', text: '3/8' }]);
  assert.deepEqual(leaks(sent(tsv), ['Ana', 'Lima', 'Ben', 'Cole']), []);
});

test('#3 Korean names: given name alone and with particles are blanked', () => {
  const raw = '김민준: 민준이가 말한 것처럼 3/8이 커요\n이서연: 김민준이 틀렸어요, 서연은 3/5';
  const payload = sent(raw);
  assert.deepEqual(leaks(payload, ['민준', '서연', '김민준', '이서연']), []);
});

test('#4 an empty answer line sends no name', () => {
  const rows = parseResponses('Ana Lima: 3/5\nBen Cole:');
  assert.deepEqual(rows[1], { name: 'Ben Cole', text: BLANK });
  assert.deepEqual(leaks(sent('Ana Lima: 3/5\nBen Cole:'), ['Ben', 'Cole']), []);
});

test('#5 name parts in every common shape are blanked', () => {
  const scrub = makeNameScrubber(['Lima, Ana', "Mary-Jane O'Brien", 'José Ruiz', 'Juan Carlos de la Cruz']);
  const out = scrub('Lima said Mary agreed with O’Brien and José; Carlos too').text;
  assert.deepEqual(leaks(out, ['Lima', 'Mary', 'Brien', 'José', 'Carlos']), []);
  // five-word names still parse as "Name: answer"
  const rows = parseResponses('Juan Carlos de la Cruz: 3/5\nAna: 3/8');
  assert.equal(rows[0].name, 'Juan Carlos de la Cruz');
});

test('#5 first and last name columns are joined, so the surname is blanked too', () => {
  const csv = 'First name,Last name,Answer\nAna,Lima,Lima helped me\nBen,Cole,ok';
  const rows = parseResponses(csv);
  assert.equal(rows[0].name, 'Ana Lima');
  assert.deepEqual(leaks(sent(csv), ['Lima', 'Cole']), []);
});

test('#6 a stray inch mark does not swallow the next students', () => {
  const csv = 'Name,Answer\nAna Lima,the bar is 12" long\nBen Cole,3 is less\nCara Diaz,8 is bigger';
  const rows = parseResponses(csv);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].text, 'the bar is 12" long');
  assert.deepEqual(leaks(sent(csv), ['Ben', 'Cara']), []);
});

test('#9 only bracketed ids become names; a student\'s own "S02" stays', () => {
  const key = { S02: 'Ben Cole' };
  assert.equal(restoreNames('[S02] took the bus S02 route', key), 'Ben Cole took the bus S02 route');
  assert.equal(restoreNames('[S99] unknown', key), '[S99] unknown');
});

test('#10 the shown quote is the student\'s own text, and very short quotes are refused', () => {
  const answer = 'I think 3/8 is   bigger because 8 > 5';
  assert.equal(findQuote('I THINK 3/8 IS BIGGER', answer), 'I think 3/8 is   bigger');
  assert.equal(findQuote('er', answer), null);
  const { groups } = reconcile({ groups: [{ kind: 'misconception', label: 'x', why: '', reteach_move: '', check_question: '',
    members: [{ sid: 'S01', evidence: '8 IS BIGGER' }] }] }, [{ sid: 'S01', text: 'because 8 is bigger' }]);
  assert.equal(groups[0].members[0].quote, '8 is bigger');
});

test('#11 a blank CSV answer stays in the class as "(no answer)"', () => {
  const rows = parseResponses('Name,Answer\nAna,3/5\nBen,');
  assert.deepEqual(rows[1], { name: 'Ben', text: BLANK });
});

test('#12 one "Because: ..." line in a plain list is not a name', () => {
  const rows = parseResponses('3/5 is bigger\nBecause: eighths are smaller\n3/8\n3/5 fifths are bigger');
  assert.ok(rows.every((r) => r.name === ''));
  assert.ok(!sent('3/5 is bigger\nBecause: eighths are smaller\nbecause 8 > 5').includes('[name]'));
});

test('#13 names in the question or answer key can be blanked with the same scrubber', () => {
  const { scrub } = pseudonymize([{ name: 'Ana Lima', text: '3/5' }, { name: 'Ben', text: '3/8' }]);
  assert.equal(scrub("Ana's group: which is bigger?").text, "[name]'s group: which is bigger?");
});
