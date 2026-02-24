import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_DELAY_URL = 'https://www.gstatic.com/generate_204';
const DEFAULT_LIMIT = 20;

function usage() {
  console.log(`
Clash Verge 代理切换/测试工具

用法:
  node clash-verge-proxy-tool.js <command> [options]

命令:
  status                     显示连接状态、模式、可切换分组概览
  list                       列出可切换分组(Selector/URLTest/Fallback/LoadBalance)
  nodes --group=GLOBAL       列出某分组下全部候选节点
  switch --group=GLOBAL --to="节点名" [--test]
                             切换分组到指定节点，--test 会切换后立即测速
  test --name="节点或分组名"  对指定节点/分组测速
  fastest --group=GLOBAL     测试分组候选并切换到最快节点(可 --dry-run)

通用选项:
  --controller=127.0.0.1:9097     Clash External Controller
  --socket=/tmp/verge/verge-mihomo.sock
                                   Clash Unix Socket
  --secret=xxxx                    Controller 鉴权密钥
  --config=/path/config.yaml       指定配置文件读取 controller/socket/secret
  --url=https://www.gstatic.com/generate_204
                                   测速 URL
  --timeout=8000                   超时毫秒
  --limit=20                       fastest 命令最多测试多少个候选
  --include-direct                 fastest 中包含 DIRECT/REJECT
  --dry-run                        fastest 只评估不切换
  --verbose                        输出调试信息
  --help                           显示帮助

示例:
  node clash-verge-proxy-tool.js status
  node clash-verge-proxy-tool.js nodes --group=GLOBAL
  node clash-verge-proxy-tool.js switch --group=GLOBAL --to="🇺🇸 USA 025" --test
  node clash-verge-proxy-tool.js test --name=agogogo
  node clash-verge-proxy-tool.js fastest --group=GLOBAL --limit=15
`);
}

function unquote(value) {
  if (!value) return '';
  let v = String(value).trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1);
  }
  return v.trim();
}

function normalizeController(value) {
  let raw = unquote(value);
  if (!raw) return '';
  raw = raw.replace(/^https?:\/\//i, '').trim();
  return raw;
}

function parseArgs(argv) {
  const args = {
    command: 'status',
    controller: '',
    socket: '',
    secret: '',
    config: '',
    group: '',
    to: '',
    name: '',
    timeoutMs: DEFAULT_TIMEOUT_MS,
    delayUrl: DEFAULT_DELAY_URL,
    limit: DEFAULT_LIMIT,
    includeDirect: false,
    dryRun: false,
    testAfterSwitch: false,
    verbose: false
  };

  for (const rawArg of argv) {
    const arg = String(rawArg || '').trim();
    if (!arg) continue;

    if (!arg.startsWith('--') && args.command === 'status') {
      args.command = arg;
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      args.command = 'help';
      continue;
    }
    if (arg === '--verbose') {
      args.verbose = true;
      continue;
    }
    if (arg === '--include-direct') {
      args.includeDirect = true;
      continue;
    }
    if (arg === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (arg === '--test') {
      args.testAfterSwitch = true;
      continue;
    }
    if (arg.startsWith('--controller=')) {
      args.controller = normalizeController(arg.slice('--controller='.length));
      continue;
    }
    if (arg.startsWith('--socket=')) {
      args.socket = unquote(arg.slice('--socket='.length));
      continue;
    }
    if (arg.startsWith('--secret=')) {
      args.secret = unquote(arg.slice('--secret='.length));
      continue;
    }
    if (arg.startsWith('--config=')) {
      args.config = unquote(arg.slice('--config='.length));
      continue;
    }
    if (arg.startsWith('--group=')) {
      args.group = unquote(arg.slice('--group='.length));
      continue;
    }
    if (arg.startsWith('--to=')) {
      args.to = unquote(arg.slice('--to='.length));
      continue;
    }
    if (arg.startsWith('--name=')) {
      args.name = unquote(arg.slice('--name='.length));
      continue;
    }
    if (arg.startsWith('--url=')) {
      args.delayUrl = unquote(arg.slice('--url='.length)) || DEFAULT_DELAY_URL;
      continue;
    }
    if (arg.startsWith('--timeout=')) {
      const n = parseInt(arg.slice('--timeout='.length), 10);
      if (!Number.isNaN(n) && n >= 1000 && n <= 120000) args.timeoutMs = n;
      continue;
    }
    if (arg.startsWith('--limit=')) {
      const n = parseInt(arg.slice('--limit='.length), 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 200) args.limit = n;
      continue;
    }
  }

  return args;
}

function readKeyValueYaml(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return {};
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  const out = {};
  for (const line of lines) {
    if (/^\s*#/.test(line)) continue;
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    const val = unquote(m[2]);
    out[key] = val;
  }
  return out;
}

function getDefaultConfigCandidates() {
  const base = path.join(os.homedir(), 'Library', 'Application Support', 'io.github.clash-verge-rev.clash-verge-rev');
  return [
    path.join(base, 'config.yaml'),
    path.join(base, 'clash-verge.yaml')
  ];
}

function uniqByKey(list, getKey) {
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const key = getKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function pickSecrets(preferred, fromConfig) {
  if (preferred) return [preferred];
  const candidates = [fromConfig || '', '', 'set-your-secret'];
  return uniqByKey(candidates, (v) => String(v));
}

function buildEndpointCandidates(args) {
  const endpointCandidates = [];

  if (args.socket) {
    endpointCandidates.push({
      mode: 'socket',
      socketPath: args.socket,
      controller: '',
      secret: args.secret || ''
    });
  }

  if (args.controller) {
    endpointCandidates.push({
      mode: 'controller',
      socketPath: '',
      controller: normalizeController(args.controller),
      secret: args.secret || ''
    });
  }

  const configPaths = [];
  if (args.config) configPaths.push(args.config);
  for (const p of getDefaultConfigCandidates()) configPaths.push(p);

  for (const filePath of uniqByKey(configPaths, (v) => v)) {
    if (!fs.existsSync(filePath)) continue;
    const kv = readKeyValueYaml(filePath);
    const controller = normalizeController(kv['external-controller'] || '');
    const socketPath = unquote(kv['external-controller-unix'] || '');
    const secret = unquote(kv.secret || '');

    if (socketPath) {
      endpointCandidates.push({
        mode: 'socket',
        socketPath,
        controller: '',
        secret
      });
    }
    if (controller) {
      endpointCandidates.push({
        mode: 'controller',
        socketPath: '',
        controller,
        secret
      });
    }
  }

  endpointCandidates.push(
    { mode: 'socket', socketPath: '/tmp/verge/verge-mihomo.sock', controller: '', secret: '' },
    { mode: 'controller', socketPath: '', controller: '127.0.0.1:9097', secret: '' },
    { mode: 'controller', socketPath: '', controller: '127.0.0.1:9090', secret: '' }
  );

  return uniqByKey(endpointCandidates, (it) => `${it.mode}:${it.socketPath || it.controller}`);
}

function parseControllerHostPort(controller) {
  const c = normalizeController(controller);
  const [hostPart, portPart] = c.split(':');
  const host = hostPart || '127.0.0.1';
  const port = Number(portPart || 9090);
  return { host, port };
}

function requestRaw({ endpoint, method, pathName, body, timeoutMs, secret }) {
  return new Promise((resolve, reject) => {
    const headers = {
      Accept: 'application/json'
    };
    let bodyStr = '';
    if (body !== undefined) {
      bodyStr = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    if (secret) {
      headers.Authorization = `Bearer ${secret}`;
    }

    const options = {
      method,
      path: pathName,
      headers
    };

    if (endpoint.mode === 'socket') {
      options.socketPath = endpoint.socketPath;
    } else {
      const { host, port } = parseControllerHostPort(endpoint.controller);
      options.host = host;
      options.port = port;
    }

    const req = http.request(options, (res) => {
      let raw = '';
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        let parsed = raw;
        try {
          parsed = raw ? JSON.parse(raw) : {};
        } catch {
          parsed = raw;
        }

        const statusCode = Number(res.statusCode || 0);
        if (statusCode >= 200 && statusCode < 300) {
          resolve(parsed);
          return;
        }

        let msg = `HTTP ${statusCode}`;
        if (parsed && typeof parsed === 'object' && parsed.message) {
          msg += `: ${parsed.message}`;
        } else if (typeof parsed === 'string' && parsed.trim()) {
          msg += `: ${parsed.trim().slice(0, 200)}`;
        }
        reject(new Error(msg));
      });
    });

    req.on('error', (err) => reject(err));
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`request_timeout_${timeoutMs}ms`));
    });
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

class ClashClient {
  constructor(endpoint, secret, timeoutMs) {
    this.endpoint = endpoint;
    this.secret = secret || '';
    this.timeoutMs = timeoutMs;
  }

  async get(pathName) {
    return requestRaw({
      endpoint: this.endpoint,
      method: 'GET',
      pathName,
      timeoutMs: this.timeoutMs,
      secret: this.secret
    });
  }

  async put(pathName, body) {
    return requestRaw({
      endpoint: this.endpoint,
      method: 'PUT',
      pathName,
      body,
      timeoutMs: this.timeoutMs,
      secret: this.secret
    });
  }
}

async function detectClient(args) {
  const candidates = buildEndpointCandidates(args);
  const errors = [];

  for (const endpoint of candidates) {
    const secrets = pickSecrets(args.secret, endpoint.secret);
    for (const secret of secrets) {
      try {
        const client = new ClashClient(endpoint, secret, 2500);
        const ver = await client.get('/version');
        return {
          client: new ClashClient(endpoint, secret, args.timeoutMs),
          endpoint,
          secret,
          version: ver
        };
      } catch (error) {
        const where = endpoint.mode === 'socket' ? endpoint.socketPath : endpoint.controller;
        errors.push(`${endpoint.mode}@${where} (${secret ? 'with-secret' : 'no-secret'}): ${error.message}`);
      }
    }
  }

  throw new Error(`无法连接 Clash Controller。\n尝试记录:\n- ${errors.join('\n- ')}`);
}

function getSwitchableGroups(proxiesObj) {
  const list = [];
  for (const [name, proxy] of Object.entries(proxiesObj || {})) {
    const type = String(proxy.type || '');
    if (!['Selector', 'URLTest', 'Fallback', 'LoadBalance'].includes(type)) continue;
    const all = Array.isArray(proxy.all) ? proxy.all : [];
    list.push({
      name,
      type,
      now: String(proxy.now || ''),
      all
    });
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  return list;
}

function printGroups(groups) {
  if (groups.length === 0) {
    console.log('未发现可切换代理分组。');
    return;
  }
  for (const g of groups) {
    console.log(`- [${g.type}] ${g.name} | now=${g.now || 'N/A'} | candidates=${g.all.length}`);
  }
}

function printNodes(groupName, now, nodes) {
  console.log(`分组: ${groupName}`);
  console.log(`当前: ${now || 'N/A'}`);
  console.log(`候选数: ${nodes.length}`);
  for (const node of nodes) {
    const marker = node === now ? '*' : ' ';
    console.log(`${marker} ${node}`);
  }
}

async function getAllProxies(client) {
  const resp = await client.get('/proxies');
  return resp.proxies || {};
}

async function getGroup(client, groupName) {
  const p = await client.get(`/proxies/${encodeURIComponent(groupName)}`);
  return p;
}

async function delayTest(client, name, url, timeoutMs) {
  const pathName = `/proxies/${encodeURIComponent(name)}/delay?url=${encodeURIComponent(url)}&timeout=${encodeURIComponent(String(timeoutMs))}`;
  const data = await client.get(pathName);
  return Number(data.delay);
}

async function commandStatus(clientInfo) {
  const { client, endpoint, secret, version } = clientInfo;
  const cfg = await client.get('/configs');
  const proxies = await getAllProxies(client);
  const groups = getSwitchableGroups(proxies);
  const endpointLabel = endpoint.mode === 'socket' ? endpoint.socketPath : endpoint.controller;

  console.log(`连接方式: ${endpoint.mode} (${endpointLabel})`);
  console.log(`鉴权: ${secret ? 'Bearer 已启用' : '无'}`);
  console.log(`核心版本: ${version.version || 'unknown'} (meta=${String(version.meta)})`);
  console.log(`模式: ${cfg.mode || 'unknown'} | mixed-port=${cfg['mixed-port'] || 0} | allow-lan=${String(cfg['allow-lan'])}`);
  console.log('');
  console.log('可切换分组:');
  printGroups(groups);
}

async function commandList(clientInfo) {
  const { client } = clientInfo;
  const proxies = await getAllProxies(client);
  const groups = getSwitchableGroups(proxies);
  printGroups(groups);
}

async function commandNodes(clientInfo, args) {
  const { client } = clientInfo;
  if (!args.group) throw new Error('nodes 命令需要 --group');
  const group = await getGroup(client, args.group);
  const all = Array.isArray(group.all) ? group.all : [];
  printNodes(args.group, String(group.now || ''), all);
}

async function commandSwitch(clientInfo, args) {
  const { client } = clientInfo;
  if (!args.group) throw new Error('switch 命令需要 --group');
  if (!args.to) throw new Error('switch 命令需要 --to');

  await client.put(`/proxies/${encodeURIComponent(args.group)}`, { name: args.to });
  const group = await getGroup(client, args.group);
  const now = String(group.now || '');
  console.log(`切换完成: [${args.group}] -> ${now}`);

  if (args.testAfterSwitch) {
    const delay = await delayTest(client, now, args.delayUrl, args.timeoutMs);
    console.log(`测速结果: ${now} -> ${delay} ms (${args.delayUrl})`);
  }
}

async function commandTest(clientInfo, args) {
  const { client } = clientInfo;
  const name = args.name || args.to || args.group || 'GLOBAL';
  const delay = await delayTest(client, name, args.delayUrl, args.timeoutMs);
  console.log(`测速: ${name} -> ${delay} ms (${args.delayUrl})`);
}

function shouldSkipNode(name, includeDirect) {
  if (includeDirect) return false;
  return name === 'DIRECT' || name === 'REJECT' || name === 'COMPATIBLE';
}

async function commandFastest(clientInfo, args) {
  const { client } = clientInfo;
  if (!args.group) throw new Error('fastest 命令需要 --group');

  const group = await getGroup(client, args.group);
  const allNodes = (Array.isArray(group.all) ? group.all : []).filter((name) => !shouldSkipNode(name, args.includeDirect));
  if (allNodes.length === 0) throw new Error(`分组 ${args.group} 没有可测试节点`);

  const nodes = allNodes.slice(0, args.limit);
  const results = [];
  console.log(`开始测速: group=${args.group}, candidates=${nodes.length}, url=${args.delayUrl}`);

  for (const name of nodes) {
    try {
      const delay = await delayTest(client, name, args.delayUrl, args.timeoutMs);
      results.push({ name, delay, ok: true });
      console.log(`  ✅ ${name} -> ${delay} ms`);
    } catch (error) {
      results.push({ name, delay: Infinity, ok: false, error: error.message });
      console.log(`  ❌ ${name} -> ${error.message}`);
    }
  }

  const okList = results.filter((r) => r.ok).sort((a, b) => a.delay - b.delay);
  if (okList.length === 0) {
    throw new Error('所有候选测速失败，未进行切换');
  }

  const winner = okList[0];
  console.log('');
  console.log(`最快节点: ${winner.name} (${winner.delay} ms)`);

  if (args.dryRun) {
    console.log('dry-run 模式: 未执行切换');
    return;
  }

  await client.put(`/proxies/${encodeURIComponent(args.group)}`, { name: winner.name });
  const after = await getGroup(client, args.group);
  console.log(`切换完成: [${args.group}] -> ${after.now || winner.name}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === 'help') {
    usage();
    return;
  }

  const clientInfo = await detectClient(args);

  if (args.verbose) {
    const endpoint = clientInfo.endpoint.mode === 'socket' ? clientInfo.endpoint.socketPath : clientInfo.endpoint.controller;
    console.log(`[debug] controller ready: ${clientInfo.endpoint.mode} ${endpoint}`);
  }

  switch (args.command) {
    case 'status':
      await commandStatus(clientInfo);
      break;
    case 'list':
      await commandList(clientInfo);
      break;
    case 'nodes':
      await commandNodes(clientInfo, args);
      break;
    case 'switch':
      await commandSwitch(clientInfo, args);
      break;
    case 'test':
      await commandTest(clientInfo, args);
      break;
    case 'fastest':
      await commandFastest(clientInfo, args);
      break;
    default:
      throw new Error(`未知命令: ${args.command}。可用命令: status/list/nodes/switch/test/fastest`);
  }
}

main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
});

