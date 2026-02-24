import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

const DEFAULT_APP_PATH = '/Applications/WeChat.app';
const DEFAULT_BUNDLE_ID = 'com.tencent.xinWeChat';

function parseCliArgs(argv) {
  const args = {
    keyword: '',
    appPath: DEFAULT_APP_PATH,
    bundleId: DEFAULT_BUNDLE_ID,
    openResult: true,
    openFirstResult: true,
    focusDelayMs: 1200,
    inputDelayMs: 300,
    resultDelayMs: 350,
    summaryDir: './output',
    dryRun: false
  };

  for (const arg of argv) {
    if (arg.startsWith('--keyword=')) {
      args.keyword = arg.slice('--keyword='.length).trim();
      continue;
    }
    if (arg.startsWith('--q=')) {
      args.keyword = arg.slice('--q='.length).trim();
      continue;
    }
    if (arg.startsWith('--app-path=')) {
      args.appPath = arg.slice('--app-path='.length).trim() || DEFAULT_APP_PATH;
      continue;
    }
    if (arg.startsWith('--bundle-id=')) {
      args.bundleId = arg.slice('--bundle-id='.length).trim() || DEFAULT_BUNDLE_ID;
      continue;
    }
    if (arg === '--no-open-result') {
      args.openResult = false;
      continue;
    }
    if (arg === '--no-open-first-result') {
      args.openFirstResult = false;
      continue;
    }
    if (arg.startsWith('--focus-delay-ms=')) {
      const n = parseInt(arg.slice('--focus-delay-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 10000) args.focusDelayMs = n;
      continue;
    }
    if (arg.startsWith('--input-delay-ms=')) {
      const n = parseInt(arg.slice('--input-delay-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 10000) args.inputDelayMs = n;
      continue;
    }
    if (arg.startsWith('--result-delay-ms=')) {
      const n = parseInt(arg.slice('--result-delay-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 10000) args.resultDelayMs = n;
      continue;
    }
    if (arg.startsWith('--summary-dir=')) {
      args.summaryDir = arg.slice('--summary-dir='.length).trim() || './output';
      continue;
    }
    if (arg === '--dry-run') {
      args.dryRun = true;
      continue;
    }
  }

  return args;
}

function runCommand(cmd, cmdArgs, options = {}) {
  const result = spawnSync(cmd, cmdArgs, {
    stdio: 'pipe',
    encoding: 'utf8',
    ...options
  });
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim();
    const stdout = (result.stdout || '').trim();
    const detail = stderr || stdout || `exit code ${result.status}`;
    throw new Error(`${cmd} ${cmdArgs.join(' ')} failed: ${detail}`);
  }
  return result;
}

function openWeChat(appPath, bundleId) {
  if (fs.existsSync(appPath)) {
    runCommand('open', ['-a', appPath]);
    return;
  }
  runCommand('open', ['-b', bundleId]);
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
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function runAppleScriptSearch(args) {
  const script = `
on run argv
  set keyword to item 1 of argv
  set bundleId to item 2 of argv
  set shouldOpenResult to item 3 of argv
  set shouldOpenFirstResult to item 4 of argv
  set focusDelaySec to (item 5 of argv) as number
  set inputDelaySec to (item 6 of argv) as number
  set resultDelaySec to (item 7 of argv) as number

  tell application id bundleId to activate
  delay focusDelaySec

  tell application "System Events"
    keystroke "f" using {command down}
    delay 0.2
    keystroke "a" using {command down}
    key code 51
    keystroke keyword
    delay inputDelaySec
    if shouldOpenResult is "1" then
      key code 36
      delay resultDelaySec
      if shouldOpenFirstResult is "1" then
        key code 36
      end if
    end if
  end tell
end run
`;

  runCommand(
    'osascript',
    [
      '-',
      args.keyword,
      args.bundleId,
      args.openResult ? '1' : '0',
      args.openFirstResult ? '1' : '0',
      String(args.focusDelayMs / 1000),
      String(args.inputDelayMs / 1000),
      String(args.resultDelayMs / 1000)
    ],
    { input: script }
  );
}

function writeSummary(args, status, errorMessage = '') {
  ensureDir(args.summaryDir);
  const stamp = nowStamp();
  const base = path.join(args.summaryDir, `wechat_local_search_${stamp}`);
  const payload = {
    runTime: new Date().toISOString(),
    status,
    error: errorMessage,
    settings: {
      keyword: args.keyword,
      appPath: args.appPath,
      bundleId: args.bundleId,
      openResult: args.openResult,
      openFirstResult: args.openFirstResult,
      focusDelayMs: args.focusDelayMs,
      inputDelayMs: args.inputDelayMs,
      resultDelayMs: args.resultDelayMs,
      summaryDir: args.summaryDir
    }
  };
  fs.writeFileSync(`${base}.json`, JSON.stringify(payload, null, 2));
  const md = [
    '# WeChat Local Search Summary',
    '',
    `- Status: ${status}`,
    `- Run Time: ${payload.runTime}`,
    `- Keyword: ${args.keyword}`,
    `- Open Result: ${args.openResult}`,
    `- Open First Result: ${args.openFirstResult}`,
    `- Error: ${errorMessage || 'N/A'}`,
    ''
  ].join('\n');
  fs.writeFileSync(`${base}.md`, `${md}\n`);
  return { jsonPath: `${base}.json`, mdPath: `${base}.md` };
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));

  if (process.platform !== 'darwin') {
    throw new Error('本脚本仅支持 macOS。');
  }
  if (!args.keyword) {
    throw new Error('缺少 --keyword 参数，例如: node wechat-local-search.js --keyword="公众号名"');
  }

  console.log('🚀 本机微信搜索开始');
  console.log(`🔎 keyword: ${args.keyword}`);
  console.log(`📦 bundleId: ${args.bundleId}`);
  console.log(`📁 appPath: ${args.appPath}`);
  console.log(`↩️ openResult: ${args.openResult}`);
  console.log(`➡️ openFirstResult: ${args.openFirstResult}`);
  console.log(`📝 summaryDir: ${args.summaryDir}`);
  if (args.dryRun) {
    console.log('🧪 dry-run: true（仅打印参数，不执行）');
    return;
  }

  openWeChat(args.appPath, args.bundleId);
  runAppleScriptSearch(args);
  const paths = writeSummary(args, 'success', '');
  console.log('✅ 已触发微信搜索');
  console.log(`💾 摘要: ${paths.jsonPath}`);
  console.log(`📝 摘要: ${paths.mdPath}`);
}

try {
  main();
} catch (error) {
  const args = parseCliArgs(process.argv.slice(2));
  try {
    const paths = writeSummary(args, 'failed', error.message || 'unknown_error');
    console.error(`💾 摘要: ${paths.jsonPath}`);
    console.error(`📝 摘要: ${paths.mdPath}`);
  } catch {
    // ignore summary write failure
  }
  console.error(`❌ 失败: ${error.message}`);
  console.error('提示: 请在 macOS「隐私与安全性 -> 辅助功能」里给终端授权。');
  process.exitCode = 1;
}
