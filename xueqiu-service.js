import http from 'http';
import { randomUUID } from 'crypto';
import { spawn } from 'child_process';

const PORT = parseInt(process.env.PORT || '3000', 10);
const API_TOKEN = (process.env.API_TOKEN || '').trim();
const MAX_LOG_LINES = 600;

const SCRIPT_MAP = {
  'hot-topics': 'xueqiu-hot-topics.js',
  'experts-3d': 'xueqiu-experts-3d.js',
  'google-search': 'google-topic-search.js',
  'sogou-topic-md': 'sogou-topic-search-save-md.js',
  'wechat-sogou-search': 'sogou-wechat-account-search.js',
  'wechat-sogou-articles': 'sogou-wechat-article-by-account.js',
  crawler: 'xueqiu-crawler.js'
};

const jobs = new Map();
let runningJobId = '';

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

function authOk(req) {
  if (!API_TOKEN) return true;
  const headerToken = String(req.headers['x-api-token'] || '').trim();
  const auth = String(req.headers.authorization || '').trim();
  const bearerToken = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  return headerToken === API_TOKEN || bearerToken === API_TOKEN;
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
      if (raw.length > 1024 * 1024) {
        reject(new Error('payload_too_large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('invalid_json'));
      }
    });
    req.on('error', reject);
  });
}

function appendLogs(job, text) {
  const lines = String(text || '').split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) return;
  job.logs.push(...lines);
  if (job.logs.length > MAX_LOG_LINES) {
    job.logs.splice(0, job.logs.length - MAX_LOG_LINES);
  }
}

function positiveInt(value, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

function buildArgs(kind, options = {}) {
  const args = [];
  if (kind === 'hot-topics') {
    const limit = positiveInt(options.limit, 1, 50);
    const days = positiveInt(options.days, 0, 60);
    const maxSteps = positiveInt(options.maxSteps, 5, 500);
    const fullContentLimit = positiveInt(options.fullContentLimit, 0, 2000);

    if (limit !== null) args.push(`--limit=${limit}`);
    if (days !== null) args.push(`--days=${days}`);
    if (maxSteps !== null) args.push(`--max-steps=${maxSteps}`);
    if (options.headless !== false) args.push('--headless');
    if (options.saveHtml === false) args.push('--no-save-html');
    if (options.fullContent === true) args.push('--full-content');
    if (fullContentLimit !== null) args.push(`--full-content-limit=${fullContentLimit}`);
    return args;
  }

  if (kind === 'experts-3d') {
    const days = positiveInt(options.days, 1, 30);
    const maxSteps = positiveInt(options.maxSteps, 10, 1000);
    if (days !== null) args.push(`--days=${days}`);
    if (maxSteps !== null) args.push(`--max-steps=${maxSteps}`);
    if (options.headless !== false) args.push('--headless');
    if (options.saveHtml === true) args.push('--save-html');
    return args;
  }

  if (kind === 'crawler') {
    const maxLoadSteps = positiveInt(options.maxLoadSteps, 5, 500);
    if (maxLoadSteps !== null) args.push(`--max-load-steps=${maxLoadSteps}`);
    if (Array.isArray(options.onlyTabs) && options.onlyTabs.length > 0) {
      args.push(`--only=${options.onlyTabs.join(',')}`);
    }
    if (options.focusFailed === true) args.push('--focus-failed');
    return args;
  }

  if (kind === 'google-search') {
    const query = String(options.query || options.q || '').trim();
    const pages = positiveInt(options.pages, 1, 10);
    const language = String(options.language || 'zh-CN').trim();
    const site = String(options.site || '').trim();
    const timeRange = String(options.timeRange || options['time-range'] || '').trim();
    const dateFrom = String(options.dateFrom || options['date-from'] || '').trim();
    const dateTo = String(options.dateTo || options['date-to'] || '').trim();

    if (query) args.push(`--query=${query}`);
    if (pages !== null) args.push(`--pages=${pages}`);
    if (language) args.push(`--language=${language}`);
    if (site) args.push(`--site=${site}`);
    if (timeRange) args.push(`--time-range=${timeRange}`);
    if (dateFrom) args.push(`--date-from=${dateFrom}`);
    if (dateTo) args.push(`--date-to=${dateTo}`);
    if (options.headless !== false) args.push('--headless');
    return args;
  }

  if (kind === 'sogou-topic-md') {
    const query = String(options.query || options.q || '').trim();
    const pages = positiveInt(options.pages, 1, 30);
    const waitMs = positiveInt(options.waitMs ?? options['wait-ms'], 0, 120000);
    const timeoutMs = positiveInt(options.timeoutMs ?? options['timeout-ms'], 10000, 300000);
    const verifyTimeoutMs = positiveInt(
      options.verifyTimeoutMs ?? options['verify-timeout-ms'],
      10000,
      3600000
    );
    const dateFrom = String(options.dateFrom || options['date-from'] || '').trim();
    const dateTo = String(options.dateTo || options['date-to'] || '').trim();
    const maxLinks = positiveInt(options.maxLinks ?? options['max-links'], 0, 5000);
    const searchMode = String(options.searchMode || options['search-mode'] || '').trim().toLowerCase();
    const verifyMode = String(options.verifyMode || options['verify-mode'] || '').trim().toLowerCase();

    if (query) args.push(`--query=${query}`);
    if (pages !== null) args.push(`--pages=${pages}`);
    if (waitMs !== null) args.push(`--wait-ms=${waitMs}`);
    if (timeoutMs !== null) args.push(`--timeout-ms=${timeoutMs}`);
    if (verifyTimeoutMs !== null) args.push(`--verify-timeout-ms=${verifyTimeoutMs}`);
    if (dateFrom) args.push(`--date-from=${dateFrom}`);
    if (dateTo) args.push(`--date-to=${dateTo}`);
    if (maxLinks !== null) args.push(`--max-links=${maxLinks}`);
    if (searchMode === 'http' || searchMode === 'browser') args.push(`--search-mode=${searchMode}`);
    if (verifyMode === 'skip' || verifyMode === 'wait') args.push(`--verify-mode=${verifyMode}`);
    if (options.headless !== false) args.push('--headless');
    if (options.dedupe === false || options.noDedupe === true) args.push('--no-dedupe');
    return args;
  }

  if (kind === 'wechat-sogou-search') {
    const query = String(options.query || options.q || '').trim();
    const pages = positiveInt(options.pages, 1, 10);
    const waitMs = positiveInt(options.waitMs ?? options['wait-ms'], 0, 120000);

    if (query) args.push(`--query=${query}`);
    if (pages !== null) args.push(`--pages=${pages}`);
    if (waitMs !== null) args.push(`--wait-ms=${waitMs}`);
    if (options.headless !== false) args.push('--headless');
    return args;
  }

  if (kind === 'wechat-sogou-articles') {
    const account = String(options.account || '').trim();
    const keyword = String(options.keyword || '').trim();
    const pages = positiveInt(options.pages, 1, 50);
    const waitMs = positiveInt(options.waitMs ?? options['wait-ms'], 0, 120000);
    const recentDays = positiveInt(
      options.recentDays ?? options['recent-days'] ?? options.days,
      0,
      3650
    );
    const matchMode = String(options.matchMode || options['match-mode'] || '').trim().toLowerCase();
    const sort = String(options.sort || '').trim().toLowerCase();
    const dateFrom = String(options.dateFrom || options['date-from'] || '').trim();
    const dateTo = String(options.dateTo || options['date-to'] || '').trim();

    if (account) args.push(`--account=${account}`);
    if (keyword) args.push(`--keyword=${keyword}`);
    if (pages !== null) args.push(`--pages=${pages}`);
    if (waitMs !== null) args.push(`--wait-ms=${waitMs}`);
    if (recentDays !== null) args.push(`--recent-days=${recentDays}`);
    if (matchMode === 'exact' || matchMode === 'contains') args.push(`--match-mode=${matchMode}`);
    if (sort === 'time-desc' || sort === 'time-asc') args.push(`--sort=${sort}`);
    if (dateFrom) args.push(`--date-from=${dateFrom}`);
    if (dateTo) args.push(`--date-to=${dateTo}`);
    if (options.headless !== false) args.push('--headless');
    return args;
  }

  return args;
}

function listJobs() {
  return [...jobs.values()]
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
    .map((job) => ({
      id: job.id,
      type: job.type,
      status: job.status,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      code: job.code,
      args: job.args,
      outputFiles: job.outputFiles
    }));
}

function parseOutputFiles(logLines) {
  const files = [];
  const regex = /\b(JSON|MD|TXT|HTML)\s*:\s*(.+)$/;
  for (const line of logLines) {
    const m = line.match(regex);
    if (!m) continue;
    files.push({
      type: m[1],
      path: m[2].trim()
    });
  }
  return files;
}

function runJob(kind, options = {}) {
  if (runningJobId) {
    return { error: `busy:${runningJobId}` };
  }
  const script = SCRIPT_MAP[kind];
  if (!script) {
    return { error: 'unsupported_job_kind' };
  }
  if (kind === 'google-search' || kind === 'sogou-topic-md' || kind === 'wechat-sogou-search') {
    const query = String(options.query || options.q || '').trim();
    if (!query) return { error: 'missing_query' };
  }
  if (kind === 'wechat-sogou-articles') {
    const account = String(options.account || '').trim();
    if (!account) return { error: 'missing_account' };
  }

  const args = buildArgs(kind, options);
  const id = randomUUID();
  const job = {
    id,
    type: kind,
    status: 'queued',
    createdAt: new Date().toISOString(),
    startedAt: '',
    finishedAt: '',
    code: null,
    args,
    options,
    logs: [],
    outputFiles: []
  };
  jobs.set(id, job);

  runningJobId = id;
  job.status = 'running';
  job.startedAt = new Date().toISOString();
  appendLogs(job, `start ${kind} -> node ${script} ${args.join(' ')}`.trim());

  const child = spawn('node', [script, ...args], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  child.stdout.on('data', (chunk) => appendLogs(job, chunk));
  child.stderr.on('data', (chunk) => appendLogs(job, chunk));

  child.on('close', (code) => {
    job.code = code;
    job.finishedAt = new Date().toISOString();
    job.status = code === 0 ? 'success' : 'failed';
    job.outputFiles = parseOutputFiles(job.logs);
    runningJobId = '';
  });

  child.on('error', (error) => {
    appendLogs(job, `spawn_error: ${error.message}`);
    job.code = -1;
    job.finishedAt = new Date().toISOString();
    job.status = 'failed';
    runningJobId = '';
  });

  return { id };
}

function notFound(res) {
  sendJson(res, 404, { error: 'not_found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const method = req.method || 'GET';

  if (pathname === '/health' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      runningJobId: runningJobId || null,
      totalJobs: jobs.size
    });
  }

  if (!authOk(req)) {
    return sendJson(res, 401, { error: 'unauthorized' });
  }

  if (pathname === '/jobs' && method === 'GET') {
    return sendJson(res, 200, {
      runningJobId: runningJobId || null,
      jobs: listJobs()
    });
  }

  if (pathname.startsWith('/jobs/') && method === 'GET') {
    const id = pathname.slice('/jobs/'.length);
    const job = jobs.get(id);
    if (!job) return notFound(res);
    return sendJson(res, 200, job);
  }

  if (pathname.startsWith('/run/') && method === 'POST') {
    const kind = pathname.slice('/run/'.length);
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (error) {
      return sendJson(res, 400, { error: error.message || 'invalid_body' });
    }
    const result = runJob(kind, body);
    if (result.error?.startsWith('busy:')) {
      return sendJson(res, 409, { error: 'service_busy', runningJobId });
    }
    if (result.error) {
      return sendJson(res, 400, { error: result.error });
    }
    return sendJson(res, 202, {
      accepted: true,
      jobId: result.id,
      check: `/jobs/${result.id}`
    });
  }

  if (pathname === '/' && method === 'GET') {
    return sendJson(res, 200, {
      service: 'chrome-auto-service',
      endpoints: [
        'GET /health',
        'GET /jobs',
        'GET /jobs/:id',
        'POST /run/hot-topics',
        'POST /run/experts-3d',
        'POST /run/google-search',
        'POST /run/sogou-topic-md',
        'POST /run/wechat-sogou-search',
        'POST /run/wechat-sogou-articles',
        'POST /run/crawler'
      ],
      auth: API_TOKEN ? 'required (x-api-token)' : 'disabled'
    });
  }

  return notFound(res);
});

server.listen(PORT, () => {
  console.log(`xueqiu-service listening on :${PORT}`);
});
