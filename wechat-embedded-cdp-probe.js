import { execSync } from 'child_process';
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

function parseCliArgs(argv) {
  const args = {
    host: '127.0.0.1',
    outputDir: './output',
    timeoutMs: 2000,
    keyword: 'PaperWeekly',
    dumpDom: false
  };
  for (const arg of argv) {
    if (arg.startsWith('--host=')) {
      args.host = arg.slice('--host='.length).trim() || '127.0.0.1';
      continue;
    }
    if (arg.startsWith('--output-dir=')) {
      args.outputDir = arg.slice('--output-dir='.length).trim() || './output';
      continue;
    }
    if (arg.startsWith('--timeout-ms=')) {
      const n = parseInt(arg.slice('--timeout-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 500) args.timeoutMs = n;
      continue;
    }
    if (arg.startsWith('--keyword=')) {
      args.keyword = arg.slice('--keyword='.length).trim() || 'PaperWeekly';
      continue;
    }
    if (arg === '--dump-dom') {
      args.dumpDom = true;
      continue;
    }
  }
  return args;
}

function nowStamp() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${mi}-${ss}`;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

function normalizeText(v) {
  return String(v || '').replace(/\s+/g, ' ').trim();
}

function getWeChatListeningPorts() {
  try {
    const cmd = "lsof -nP -iTCP -sTCP:LISTEN | rg '^WeChat\\s' | awk '{print $9}' | sed -E 's/.*:([0-9]+)$/\\1/' | sort -n | uniq";
    const out = execSync(cmd, { encoding: 'utf8' }).trim();
    if (!out) return [];
    return out
      .split('\n')
      .map((x) => parseInt(x.trim(), 10))
      .filter((x) => !Number.isNaN(x));
  } catch {
    return [];
  }
}

async function fetchJson(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    const text = await resp.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // ignore
    }
    return {
      ok: resp.ok,
      status: resp.status,
      text: text.slice(0, 3000),
      json
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      text: '',
      json: null,
      error: normalizeText(error?.message || 'fetch_failed')
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probePort(host, port, timeoutMs) {
  const endpoints = [
    '/json/version',
    '/json/list',
    '/json',
    '/json/protocol'
  ];
  const details = [];
  let wsEndpoint = '';

  for (const ep of endpoints) {
    const url = `http://${host}:${port}${ep}`;
    const r = await fetchJson(url, timeoutMs);
    details.push({ endpoint: ep, ...r });
    if (!wsEndpoint && r.json) {
      if (r.json.webSocketDebuggerUrl) wsEndpoint = r.json.webSocketDebuggerUrl;
      if (Array.isArray(r.json)) {
        const first = r.json.find((x) => x?.webSocketDebuggerUrl);
        if (first) wsEndpoint = first.webSocketDebuggerUrl;
      }
    }
  }

  return {
    host,
    port,
    cdpDetected: !!wsEndpoint,
    wsEndpoint,
    details
  };
}

async function tryConnectAndDump(wsEndpoint, keyword, dumpDom) {
  const result = {
    connected: false,
    browserContexts: 0,
    pages: [],
    domDumpPath: ''
  };
  const browser = await chromium.connectOverCDP(wsEndpoint);
  try {
    result.connected = true;
    const contexts = browser.contexts();
    result.browserContexts = contexts.length;
    for (const ctx of contexts) {
      for (const page of ctx.pages()) {
        result.pages.push({
          url: page.url(),
          title: await page.title().catch(() => '')
        });
      }
    }
    const firstPage = contexts[0]?.pages()?.[0];
    if (firstPage && keyword) {
      try {
        // Try a generic search-like fill if an input exists in currently focused embedded page.
        const candidates = ['input[type="search"]', 'input[placeholder*="搜"]', 'input', 'textarea'];
        for (const sel of candidates) {
          const el = firstPage.locator(sel).first();
          if (await el.count().catch(() => 0)) {
            await el.fill(keyword).catch(() => {});
            break;
          }
        }
      } catch {
        // ignore
      }
      if (dumpDom) {
        const html = await firstPage.content().catch(() => '');
        result.domDumpPath = html;
      }
    }
  } finally {
    await browser.close();
  }
  return result;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  ensureDir(args.outputDir);

  const ports = getWeChatListeningPorts();
  const probes = [];
  for (const port of ports) {
    probes.push(await probePort(args.host, port, args.timeoutMs));
  }

  let cdpResult = null;
  const firstCdp = probes.find((p) => p.cdpDetected && p.wsEndpoint);
  if (firstCdp) {
    try {
      cdpResult = await tryConnectAndDump(firstCdp.wsEndpoint, args.keyword, args.dumpDom);
    } catch (error) {
      cdpResult = {
        connected: false,
        error: normalizeText(error?.message || 'connect_failed')
      };
    }
  }

  const payload = {
    runTime: new Date().toISOString(),
    ports,
    probes,
    cdp: cdpResult || { connected: false, reason: 'no_cdp_endpoint_detected' }
  };

  const stamp = nowStamp();
  const jsonPath = path.join(args.outputDir, `wechat_embedded_cdp_probe_${stamp}.json`);
  const mdPath = path.join(args.outputDir, `wechat_embedded_cdp_probe_${stamp}.md`);
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2));

  const lines = [
    '# WeChat Embedded CDP Probe',
    '',
    `- Run Time: ${payload.runTime}`,
    `- WeChat Ports: ${ports.join(', ') || 'none'}`,
    `- CDP Detected: ${firstCdp ? 'yes' : 'no'}`,
    `- Connected: ${payload.cdp.connected ? 'yes' : 'no'}`,
    payload.cdp.error ? `- CDP Error: ${payload.cdp.error}` : '',
    '',
    '## Probe Summary',
    ''
  ].filter(Boolean);

  for (const p of probes) {
    lines.push(`- port ${p.port}: cdpDetected=${p.cdpDetected} ws=${p.wsEndpoint || '-'}`);
  }

  lines.push('', '## Notes', '', '- If CDP is not detected, embedded Chromium is likely running without remote-debugging enabled.');
  lines.push('- You may need app-level debug flags or a debug build to expose DevTools endpoint.');
  fs.writeFileSync(mdPath, `${lines.join('\n')}\n`);

  console.log('CDP_PROBE_DONE');
  console.log(`PORTS=${ports.join(',')}`);
  console.log(`CDP_DETECTED=${firstCdp ? '1' : '0'}`);
  console.log(`CONNECTED=${payload.cdp.connected ? '1' : '0'}`);
  if (payload.cdp.error) console.log(`CDP_ERROR=${payload.cdp.error}`);
  console.log(`JSON=${jsonPath}`);
  console.log(`MD=${mdPath}`);
}

main().catch((error) => {
  console.error(`❌ probe failed: ${normalizeText(error?.message || 'unknown_error')}`);
  process.exitCode = 1;
});
