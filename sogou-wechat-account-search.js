import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { withChromiumLaunchOptions } from './playwright-launch.js';

const DEFAULT_PAGES = 1;
const DEFAULT_OUTPUT_DIR = './output';
const DEFAULT_WAIT_MS = 1800;

function parseCliArgs(argv) {
  const args = {
    query: '',
    pages: DEFAULT_PAGES,
    headless: false,
    outputDir: DEFAULT_OUTPUT_DIR,
    waitMs: DEFAULT_WAIT_MS
  };

  for (const arg of argv) {
    if (arg.startsWith('--query=')) {
      args.query = arg.slice('--query='.length).trim();
      continue;
    }
    if (arg.startsWith('--q=')) {
      args.query = arg.slice('--q='.length).trim();
      continue;
    }
    if (arg.startsWith('--pages=')) {
      const n = parseInt(arg.slice('--pages='.length), 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 10) args.pages = n;
      continue;
    }
    if (arg === '--headless') {
      args.headless = true;
      continue;
    }
    if (arg.startsWith('--out-dir=')) {
      args.outputDir = arg.slice('--out-dir='.length).trim() || DEFAULT_OUTPUT_DIR;
      continue;
    }
    if (arg.startsWith('--wait-ms=')) {
      const n = parseInt(arg.slice('--wait-ms='.length), 10);
      if (!Number.isNaN(n) && n >= 0) args.waitMs = n;
      continue;
    }
  }

  return args;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowStamp() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${mi}`;
}

function buildSearchUrl(query, page) {
  const params = new URLSearchParams();
  params.set('type', '1');
  params.set('query', query);
  params.set('ie', 'utf8');
  if (page > 1) params.set('page', String(page));
  return `https://weixin.sogou.com/weixin?${params.toString()}`;
}

async function safeGoto(page, url, retries = 2) {
  for (let i = 0; i < retries; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
      return true;
    } catch (error) {
      console.log(`  打开失败，重试 ${i + 1}/${retries}: ${error.message}`);
      await wait(1000);
    }
  }
  return false;
}

async function waitForManualVerifyIfNeeded(page, headless) {
  const html = await page.content();
  const url = page.url();
  const blocked =
    /antispider|verify|captcha/i.test(url) ||
    /请输入验证码|访问受限|安全验证|机器人|anti-spider/i.test(html);

  if (!blocked) return;
  if (headless) {
    throw new Error('触发搜狗验证页，headless 模式无法人工过验证。请去掉 --headless 后重试。');
  }

  console.log('⚠️ 检测到搜狗验证页，请在浏览器中手工完成验证，脚本会自动继续...');
  try {
    await page.waitForFunction(() => {
      const t = document.body?.innerText || '';
      return !/请输入验证码|访问受限|安全验证|机器人|anti-spider/i.test(t);
    }, { timeout: 180000 });
  } catch {
    throw new Error('180 秒内未完成验证，任务终止。');
  }
}

async function extractPage(page) {
  return page.evaluate(() => {
    const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const normalizeUrl = (raw) => {
      const href = clean(raw);
      if (!href) return '';
      if (/^https?:\/\//i.test(href)) return href;
      if (href.startsWith('//')) return `https:${href}`;
      if (href.startsWith('/')) return `${location.origin}${href}`;
      return href;
    };

    const pickItems = () => {
      const selectors = [
        '.news-box .news-list li',
        '.news-box li',
        '.news-list li',
        '#main li'
      ];
      for (const selector of selectors) {
        const nodes = Array.from(document.querySelectorAll(selector));
        if (nodes.length > 0) return nodes;
      }
      return [];
    };

    const parseWxId = (allText) => {
      const text = clean(allText);
      const match = text.match(/(?:微信号|微信ID|账号|帐号)[:：]\s*([A-Za-z0-9_-]+)/i);
      return clean(match?.[1] || '');
    };

    const noResultNode = document.querySelector('#noresult_part1_container');
    const noResultText = clean(noResultNode?.textContent || '');

    const items = pickItems();
    const rows = items.map((li, index) => {
      const titleEl = li.querySelector('h3 a, .txt-box h3 a');
      const profileEl =
        li.querySelector('.s-p a[href*="/weixin?query="]') ||
        li.querySelector('a[href*="/weixin?query="]') ||
        li.querySelector('.s-p a');
      const avatarEl = li.querySelector('.img-box img, img');
      const introEl = li.querySelector('.txt-info, p');
      const infoLine = Array.from(li.querySelectorAll('.s-p')).map((n) => clean(n.textContent)).join(' | ');
      const allText = clean(li.textContent);

      const title = clean(titleEl?.textContent || profileEl?.textContent || '');
      const profileUrl = normalizeUrl(profileEl?.getAttribute('href') || profileEl?.href || '');
      const detailUrl = normalizeUrl(titleEl?.getAttribute('href') || titleEl?.href || '');
      const avatar = normalizeUrl(avatarEl?.getAttribute('src') || avatarEl?.getAttribute('data-src') || '');
      const intro = clean(introEl?.textContent || '');
      const wxid = parseWxId(allText);

      return {
        rankOnPage: index + 1,
        title,
        wxid,
        intro,
        infoLine,
        detailUrl,
        profileUrl,
        avatar
      };
    }).filter((x) => x.title || x.wxid || x.detailUrl || x.profileUrl);

    return {
      noResult: rows.length === 0 && !!noResultText,
      noResultText,
      rows
    };
  });
}

function escapeMd(value) {
  return String(value || '')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('`', '\\`')
    .replaceAll('\n', ' ')
    .trim();
}

function saveResult(payload, outputDir) {
  ensureDir(outputDir);
  const stamp = nowStamp();
  const jsonPath = path.join(outputDir, `sogou_wechat_accounts_${stamp}.json`);
  const mdPath = path.join(outputDir, `sogou_wechat_accounts_${stamp}.md`);

  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2));

  const lines = [
    '# 搜狗公众号搜索结果',
    '',
    `- 抓取时间: ${payload.crawlTime}`,
    `- 抓取时间(ISO): ${payload.crawlTimeISO}`,
    `- 关键词: ${payload.settings.query}`,
    `- 页数: ${payload.settings.pages}`,
    `- 总结果数: ${payload.totalResults}`,
    ''
  ];

  for (const pageInfo of payload.pages) {
    lines.push(`## 第 ${pageInfo.page} 页`);
    lines.push('');
    lines.push(`- URL: ${pageInfo.searchUrl}`);
    lines.push(`- 结果数: ${pageInfo.resultCount}`);
    if (pageInfo.noResultText) lines.push(`- 提示: ${pageInfo.noResultText}`);
    lines.push('');
    lines.push('| 排名 | 名称 | 微信号 | 简介 | 详情链接 |');
    lines.push('| ---: | --- | --- | --- | --- |');
    for (const row of pageInfo.results) {
      lines.push(
        `| ${row.globalRank} | ${escapeMd(row.title)} | ${escapeMd(row.wxid)} | ${escapeMd(row.intro)} | ${row.detailUrl ? `[打开](${row.detailUrl})` : ''} |`
      );
    }
    lines.push('');
  }

  fs.writeFileSync(mdPath, `${lines.join('\n')}\n`);
  return { jsonPath, mdPath };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.query) {
    throw new Error('缺少 --query 参数，例如: node sogou-wechat-account-search.js --query=人民日报');
  }

  console.log('🚀 搜狗公众号搜索开始');
  console.log(`🔎 query: ${args.query}`);
  console.log(`📄 pages: ${args.pages}`);
  console.log(`🖥️ headless: ${args.headless}`);

  const browser = await chromium.launch(withChromiumLaunchOptions({
    headless: args.headless,
    args: ['--disable-blink-features=AutomationControlled']
  }));
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: 'zh-CN'
  });
  const page = await context.newPage();

  const pageResults = [];
  let globalRank = 1;

  try {
    for (let p = 1; p <= args.pages; p++) {
      const searchUrl = buildSearchUrl(args.query, p);
      console.log(`\n📌 [${p}/${args.pages}] ${searchUrl}`);
      const opened = await safeGoto(page, searchUrl);
      if (!opened) {
        pageResults.push({
          page: p,
          searchUrl,
          resultCount: 0,
          noResultText: '页面打开失败',
          results: []
        });
        continue;
      }

      await waitForManualVerifyIfNeeded(page, args.headless);
      await wait(args.waitMs);

      const extracted = await extractPage(page);
      const rows = extracted.rows.map((row, idx) => ({
        ...row,
        rankOnPage: idx + 1,
        globalRank: globalRank++
      }));

      pageResults.push({
        page: p,
        searchUrl,
        resultCount: rows.length,
        noResultText: extracted.noResultText,
        noResult: extracted.noResult,
        results: rows
      });
      console.log(`  提取到 ${rows.length} 条结果`);
      if (extracted.noResultText) {
        console.log(`  页面提示: ${extracted.noResultText}`);
      }
    }
  } finally {
    await context.close();
    await browser.close();
  }

  const payload = {
    crawlTime: new Date().toLocaleString('zh-CN'),
    crawlTimeISO: new Date().toISOString(),
    settings: {
      query: args.query,
      pages: args.pages,
      headless: args.headless,
      outputDir: args.outputDir,
      waitMs: args.waitMs
    },
    totalResults: pageResults.reduce((sum, p) => sum + p.resultCount, 0),
    pageCount: pageResults.length,
    pages: pageResults
  };

  const saved = saveResult(payload, args.outputDir);
  console.log('\n🎉 完成');
  console.log(`📊 总结果数: ${payload.totalResults}`);
  console.log(`💾 JSON: ${saved.jsonPath}`);
  console.log(`📝 MD  : ${saved.mdPath}`);
}

main().catch((error) => {
  console.error(`❌ 失败: ${error.message}`);
  process.exitCode = 1;
});
