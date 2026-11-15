// Headless screenshots of the running app for the demo film and the Devpost gallery.
//   node scripts/capture.mjs <base-url> <out-dir> <chrome-executable> [--live | --replay] [--move="Name"]
// --live sorts the fractions sample with the real API (a fraction of a cent on Haiku) and saves
// the real response to <out-dir>/live_response.json. --replay serves that saved real response
// again, so the screenshots can be retaken without a new model call.
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const [base, outDir, executablePath] = process.argv.slice(2);
const live = process.argv.includes('--live');
const replay = process.argv.includes('--replay');
const moveName = (process.argv.find((a) => a.startsWith('--move=')) || '').slice(7);
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, executablePath });
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, colorScheme: 'light', locale: 'en-US',
  reducedMotion: 'reduce',
});
const page = await ctx.newPage();
if (live) {
  page.on('response', async (r) => {
    if (r.url().endsWith('/api/sort') && r.ok()) await writeFile(`${outDir}/live_response.json`, await r.text());
  });
}
if (replay) {
  const { readFile } = await import('node:fs/promises');
  const body = await readFile(`${outDir}/live_response.json`, 'utf8');
  await page.route('**/api/sort', async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({ status: 200, contentType: 'application/json', body });
  });
}
const shots = [];
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

async function shot(name, note) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${outDir}/${name}.png` });
  const { scrollY, rects } = await page.evaluate(() => {
    // Boxes of the parts the film zooms into, in screenshot pixels (CSS px x 1.5).
    const sels = ['#question', '#answerKey', '#answers', '#privacy', '#payload', '#sort', '.res-head', '.map', '.checks',
      '.note:not(.stale)', '.group', '.group .plan', '.group .members', '.partners', '.how-flow', '.limits', '.empty'];
    const out = {};
    for (const s of sels) {
      out[s] = [...document.querySelectorAll(s)].map((el) => el.getBoundingClientRect())
        .filter((r) => r.width && r.bottom > 0 && r.top < innerHeight)
        .map((r) => [r.left, r.top, r.right, r.bottom].map((v) => Math.round(v * 1.5)));
    }
    out.members = [...document.querySelectorAll('.member')].map((el) => ({ name: el.querySelector('.member-name').childNodes[0].textContent, r: el.getBoundingClientRect() }))
      .filter((m) => m.r.bottom > 0 && m.r.top < innerHeight)
      .map((m) => ({ name: m.name, box: [m.r.left, m.r.top, m.r.right, m.r.bottom].map((v) => Math.round(v * 1.5)) }));
    return { scrollY: window.scrollY, rects: out };
  });
  shots.push({ name, note, scrollY, rects });
  console.log('shot', name);
}
const scrollToEl = (sel, offset = 16) => page.evaluate(([s, o]) => {
  const el = document.querySelector(s);
  window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - o);
}, [sel, offset]);

// 1. Empty page
await page.goto(base, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await shot('01_home', 'empty page');

// 2. Fractions sample typed in (no result yet): fill fields directly so the saved run is not shown
const sample = await (await page.request.get(`${base}/samples/fractions.json`)).json();
await page.fill('#question', sample.question);
await page.fill('#answerKey', sample.answerKey);
await page.fill('#answers', sample.responses);
await page.locator('#answers').evaluate((el) => { el.scrollTop = 0; });
await shot('02_filled', 'question, key and answers pasted');

// 3. Privacy panel with the payload open
await page.click('.payload summary');
await page.evaluate(() => { const c = document.querySelector('.compose'); c.scrollTop = c.scrollHeight; });
await page.evaluate(() => { document.querySelector('#payload').scrollTop = 0; });
await shot('03_payload', 'what is sent: pseudonyms, no names');
await page.click('.payload summary');
await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('.compose').scrollTop = 0; });

// 4. Sort: loading skeleton, then the result
if (live || replay) {
  await page.click('#sort');
  await page.waitForSelector('.skeleton');
  await page.waitForTimeout(700); // let the smooth scroll to the results settle
  await shot('04_loading', 'skeleton while Claude reads');
  await page.waitForSelector('.groups', { timeout: 90000 });
} else {
  await page.click('.sample[data-id="fractions"]');
  await page.waitForSelector('.groups');
}
await page.waitForTimeout(600);
await page.evaluate(() => window.scrollTo(0, 0));
await shot('05_results', 'class map, checks, note');
const result = await page.evaluate(() => {
  const groups = [...document.querySelectorAll('.group')].map((g) => ({
    id: g.id, kind: g.querySelector('.kind').textContent, label: g.querySelector('.group-label').textContent,
    members: [...g.querySelectorAll('.member-name')].map((n) => n.childNodes[0].textContent),
  }));
  return { groups, note: document.querySelector('.note:not(.stale)')?.textContent ?? '', checks: document.querySelector('.checks')?.innerText };
});
await writeFile(`${outDir}/result.json`, JSON.stringify(result, null, 2));

// 5. First group in detail
await scrollToEl('.group');
await shot('06_group', 'first group: why, move, check, quotes');

// 6. Every later group, one shot each
const ids = result.groups.map((g) => g.id);
for (let i = 1; i < ids.length; i++) {
  await scrollToEl(`#${ids[i]}`);
  await shot(`07_group_${i + 1}`, result.groups[i].label);
}

// 6b. The teacher overrides one placement
if (moveName) {
  const target = await page.evaluate(() => document.querySelector('.group .kind.k-correct')?.closest('.group').id);
  const sel = page.locator('.member', { hasText: moveName }).locator('select.move');
  await sel.selectOption(target);
  await page.waitForTimeout(300);
  await scrollToEl(`#${target}`);
  await shot('07z_moved', `${moveName} moved by the teacher`);
}

// 7. Talk partners and actions
await scrollToEl('.partners', 120);
await shot('08_partners', 'talk partners and plan actions');

// 8. Science sample: the injection attempt in the notes (saved real run)
await page.evaluate(() => window.scrollTo(0, 0));
await page.click('.sample[data-id="falling"]');
await page.waitForSelector('.groups');
await page.waitForTimeout(600);
await page.evaluate(() => window.scrollTo(0, 0));
await shot('09_falling', 'science sample with injection note');

// 9. How it works
await scrollToEl('#how', 0);
await shot('10_how', 'how it works and limits');

await writeFile(`${outDir}/shots.json`, JSON.stringify({ viewport: [1440, 900], dpr: 1.5, shots, errors }, null, 2));
console.log('console errors:', errors.length);
await browser.close();
