// Runs one or more bundled samples through the real model and saves the result
// next to the sample (public/samples/<id>.result.json), so the hosted demo can
// show a real run without spending tokens on every click.
//
//   node --env-file=.env scripts/run-sample.mjs fractions falling tree-mass
//   SORTIE_MODEL=claude-opus-5-5 node --env-file=.env scripts/run-sample.mjs fractions --out=/tmp/x
import { readFile, writeFile } from 'node:fs/promises';
import { parseResponses, pseudonymize, checkRequest, reconcile, talkPartners } from '../public/lib/core.js';
import { Sorter } from '../server/ai.js';

const args = process.argv.slice(2);
const outDir = (args.find((a) => a.startsWith('--out=')) || '').slice(6);
const ids = args.filter((a) => !a.startsWith('--'));
const sorter = new Sorter();

for (const id of ids) {
  const sample = JSON.parse(await readFile(new URL(`../public/samples/${id}.json`, import.meta.url), 'utf8'));
  const { students } = pseudonymize(parseResponses(sample.responses));
  const checked = checkRequest({ question: sample.question, answerKey: sample.answerKey, students });
  if (!checked.ok) throw new Error(checked.error);
  const started = Date.now();
  const { result, model, usage } = await sorter.group(checked.value);
  const { groups, issues, notes } = reconcile(result, checked.value.students);
  const out = {
    groups, partners: talkPartners(groups), issues, notes,
    meta: { model, ms: Date.now() - started, inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens, at: new Date().toISOString(), saved: true },
  };
  const target = outDir ? `${outDir}/${id}.result.json` : new URL(`../public/samples/${id}.result.json`, import.meta.url);
  await writeFile(target, JSON.stringify(out, null, 2) + '\n');
  console.log(`${id}: ${model} ${out.meta.ms} ms, in ${usage?.input_tokens} out ${usage?.output_tokens}, issues ${JSON.stringify(issues)}`);
  for (const g of groups) console.log(`  [${g.kind}] ${g.label} (${g.members.length}): ${g.members.map((m) => m.sid + (m.quote ? '' : '*')).join(' ')}`);
}
