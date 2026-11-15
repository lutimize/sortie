// POST /api/sort — shared by the Vercel function (api/sort.js) and the local dev server.
// Nothing is stored: no database, and the answers are not logged.

import { checkRequest, reconcile, talkPartners } from '../public/lib/core.js';
import { Sorter, AiError } from './ai.js';

const WINDOW_MS = 10 * 60 * 1000;
const PER_IP = Number(process.env.SORTIE_PER_IP_LIMIT || 8);
const PER_INSTANCE_DAY = Number(process.env.SORTIE_DAILY_LIMIT || 300);
const MAX_BODY = 64 * 1024;

const hits = new Map();
let day = { date: '', count: 0 };

function allow(ip, now = Date.now()) {
  const list = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= PER_IP) return false;
  const today = new Date(now).toISOString().slice(0, 10);
  if (day.date !== today) day = { date: today, count: 0 };
  if (day.count >= PER_INSTANCE_DAY) return false;
  list.push(now);
  hits.set(ip, list);
  day.count++;
  if (hits.size > 5000) hits.clear();
  return true;
}

export function resetLimits() {
  hits.clear();
  day = { date: '', count: 0 };
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new AiError('Request too large.', 413);
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

export function makeHandler({ sorter } = {}) {
  let lazy = sorter;
  return async function handler(req, res) {
    if (req.method !== 'POST') return send(res, 405, { code: 'method', error: 'Use POST.' });
    if (process.env.SORTIE_LIVE === 'off') {
      return send(res, 503, { code: 'live_off', error: 'Live sorting is paused on this demo. The saved samples still work.' });
    }
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
    if (!allow(ip)) return send(res, 429, { code: 'rate_limited', error: 'Too many sorts for now. Try again in a few minutes.' });

    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      if (err instanceof AiError) return send(res, err.status, { code: 'too_large', error: err.message });
      return send(res, 400, { code: 'bad_json', error: 'Send JSON.' });
    }
    const checked = checkRequest(body);
    if (!checked.ok) return send(res, 400, { code: 'bad_input', error: checked.error });

    try {
      lazy = lazy || new Sorter();
      const started = Date.now();
      const { result, model, usage } = await lazy.group(checked.value);
      const { groups, issues, notes } = reconcile(result, checked.value.students);
      return send(res, 200, {
        groups,
        partners: talkPartners(groups),
        issues,
        notes,
        meta: {
          model,
          ms: Date.now() - started,
          inputTokens: usage?.input_tokens ?? null,
          outputTokens: usage?.output_tokens ?? null,
          at: new Date().toISOString(),
        },
      });
    } catch (err) {
      if (err instanceof AiError) return send(res, err.status, { code: 'ai_error', error: err.message });
      console.error('sort failed:', err?.message);
      return send(res, 500, { code: 'server_error', error: 'Something went wrong on the server.' });
    }
  };
}
