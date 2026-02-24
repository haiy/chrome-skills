import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { withChromiumPersistentOptions } from './playwright-launch.js';

const OUTPUT_DIR = './xueqiu-data';
const USER_DATA_DIR = path.resolve('./chrome-debug-data');
const DEFAULT_DAYS = 3;
const DEFAULT_MAX_STEPS = 500;

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseCliArgs(argv) {
  const args = {
    days: DEFAULT_DAYS,
    maxSteps: DEFAULT_MAX_STEPS,
    headless: false,
    saveHtml: false
  };

  for (const arg of argv) {
    if (arg.startsWith('--days=')) {
      const n = parseInt(arg.slice('--days='.length), 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 30) {
        args.days = n;
      }
      continue;
    }
    if (arg.startsWith('--max-steps=')) {
      const n = parseInt(arg.slice('--max-steps='.length), 10);
      if (!Number.isNaN(n) && n >= 10 && n <= 1000) {
        args.maxSteps = n;
      }
      continue;
    }
    if (arg === '--headless') {
      args.headless = true;
      continue;
    }
    if (arg === '--save-html') {
      args.saveHtml = true;
      continue;
    }
  }

  return args;
}

function getTimestampMinuteString() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${mi}`;
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function toAbsoluteUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (raw.startsWith('https://')) return raw;
  if (raw.startsWith('http://')) return `https://${raw.slice('http://'.length)}`;
  if (raw.startsWith('//')) return `https:${raw}`;
  if (raw.startsWith('/')) return `https://xueqiu.com${raw}`;
  return '';
}

function parseTimestamp(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  if (Number.isNaN(num)) return null;
  const ms = num < 1e12 ? num * 1000 : num;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseTimeString(timeStr) {
  if (!timeStr) return null;
  const now = new Date();
  const cleaned = String(timeStr)
    .replace(/修改于/g, '')
    .replace(/·.*$/, '')
    .trim();
  if (!cleaned) return null;

  if (/刚刚/.test(cleaned)) return now;

  const relativeMatch = (regex, unitMs) => {
    const match = cleaned.match(regex);
    if (match) {
      const value = parseInt(match[1], 10);
      if (!Number.isNaN(value)) {
        return new Date(now.getTime() - value * unitMs);
      }
    }
    return null;
  };

  const seconds = relativeMatch(/(\d+)\s*(?:秒(?:钟)?)(?:前)?/, 1000);
  if (seconds) return seconds;

  const minutes = relativeMatch(/(\d+)\s*(?:分钟|分)(?:钟)?(?:前)?/, 60 * 1000);
  if (minutes) return minutes;

  const hours = relativeMatch(/(\d+)\s*(?:小时|小?时|小)(?:前)?/, 60 * 60 * 1000);
  if (hours) return hours;

  const days = relativeMatch(/(\d+)\s*(?:天|日)(?:前)?/, 24 * 60 * 60 * 1000);
  if (days) return days;

  const relativeDayMatch = cleaned.match(/(今天|昨日|昨天|前天)(?:\s*(\d{1,2}):(\d{1,2}))?/);
  if (relativeDayMatch) {
    const [, label, hourStr, minuteStr] = relativeDayMatch;
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let offset = 0;
    if (label === '昨天' || label === '昨日') offset = 1;
    if (label === '前天') offset = 2;
    const date = new Date(base.getTime() - offset * 24 * 60 * 60 * 1000);
    if (hourStr !== undefined && minuteStr !== undefined) {
      date.setHours(parseInt(hourStr, 10), parseInt(minuteStr, 10), 0, 0);
      if (label === '今天' && date > now) {
        date.setDate(date.getDate() - 1);
      }
    }
    return date;
  }

  const fullDateMatch = cleaned.match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:\s*(\d{1,2}):(\d{1,2}))?/);
  if (fullDateMatch) {
    const [, year, month, day, hour = '0', minute = '0'] = fullDateMatch;
    const date = new Date(
      parseInt(year, 10),
      parseInt(month, 10) - 1,
      parseInt(day, 10),
      parseInt(hour, 10),
      parseInt(minute, 10)
    );
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const monthDayMatch = cleaned.match(/(\d{1,2})-(\d{1,2})(?:\s*(\d{1,2}):(\d{1,2}))?/);
  if (monthDayMatch) {
    const [, month, day, hour = '0', minute = '0'] = monthDayMatch;
    const nowYear = now.getFullYear();
    let date = new Date(
      nowYear,
      parseInt(month, 10) - 1,
      parseInt(day, 10),
      parseInt(hour, 10),
      parseInt(minute, 10)
    );
    if (date > now) {
      date.setFullYear(nowYear - 1);
    }
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const chineseMonthDayMatch = cleaned.match(/(\d{1,2})月(\d{1,2})日(?:\s*(?:星期|周)[一二三四五六日天])?(?:\s*(\d{1,2}):(\d{1,2}))?/);
  if (chineseMonthDayMatch) {
    const [, month, day, hour = '0', minute = '0'] = chineseMonthDayMatch;
    const nowYear = now.getFullYear();
    let date = new Date(
      nowYear,
      parseInt(month, 10) - 1,
      parseInt(day, 10),
      parseInt(hour, 10),
      parseInt(minute, 10)
    );
    if (date > now) {
      date.setFullYear(nowYear - 1);
    }
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const hmMatch = cleaned.match(/^(\d{1,2}):(\d{2})$/);
  if (hmMatch) {
    const [, hour, minute] = hmMatch;
    const date = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      parseInt(hour, 10),
      parseInt(minute, 10),
      0,
      0
    );
    if (date > now) {
      date.setDate(date.getDate() - 1);
    }
    return Number.isNaN(date.getTime()) ? null : date;
  }

  return null;
}

function normalizeTime(timeStr, timestamp) {
  const date = parseTimestamp(timestamp) || parseTimeString(timeStr);
  if (!date) return null;
  const ms = date.getTime();
  if (Number.isNaN(ms)) return null;
  return {
    iso: new Date(ms).toISOString(),
    timestamp: ms
  };
}

async function safeGoto(page, url, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
      return true;
    } catch (error) {
      console.log(`  跳转失败重试 ${i + 1}/${retries}: ${error.message}`);
      await wait(1800);
    }
  }
  return false;
}

async function clickFollowingTab(page) {
  return page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('.home-timeline-tabs a'));
    for (const tab of tabs) {
      if ((tab.textContent || '').trim() === '关注') {
        tab.click();
        return true;
      }
    }
    return false;
  });
}

async function ensureTimelineAllFilter(page) {
  return page.evaluate(() => {
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && (el.offsetParent !== null || style.position === 'fixed');
    };
    const isClickable = (el) => !!el && isVisible(el) && !el.disabled && !el.classList?.contains?.('disabled');
    const hasActiveState = (el) => {
      if (!el) return false;
      const className = el.className || '';
      if (typeof className === 'string' && /(active|selected|current|checked|on)/i.test(className)) return true;
      return el.getAttribute?.('aria-selected') === 'true' || el.getAttribute?.('aria-checked') === 'true';
    };

    const tagRoot = document.querySelector('.home-timeline .timeline__tab__tags');
    if (!tagRoot) return { found: false, clicked: false, reason: 'tag_root_not_found' };

    const filterNodes = Array.from(tagRoot.querySelectorAll('a, button, [role="button"]'));
    const allCandidates = filterNodes.filter((el) => isClickable(el) && normalizeText(el.textContent) === '全部');
    const target = allCandidates[0];
    if (!target) return { found: false, clicked: false, reason: 'all_not_found' };

    const clickNode = target.closest('a, button, [role="button"]') || target;
    if (hasActiveState(clickNode) || hasActiveState(clickNode.parentElement) || hasActiveState(target)) {
      return { found: true, clicked: false, reason: 'already_all' };
    }
    clickNode.click();
    return { found: true, clicked: true, reason: 'clicked_all' };
  });
}

async function inspectFeedState(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.home-timeline') || document.body;
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && (el.offsetParent !== null || style.position === 'fixed');
    };
    const canClick = (el) => isVisible(el) && !el.disabled && !el.classList.contains('disabled');

    const primary = root.querySelectorAll('.timeline__item, .status-item');
    const fallback = root.querySelectorAll('.container__item, [data-testid="status"], article, .item');
    const feedItems = primary.length > 0 ? primary : fallback;

    let oldestTimeText = '';
    let oldestTimestamp = '';
    if (feedItems.length > 0) {
      const lastItem = feedItems[feedItems.length - 1];
      const timeEl = lastItem.querySelector('a.date-and-source, .date-and-source, time, .time, .subinfo, .status__time, .created_at, .date');
      oldestTimeText = normalizeText(timeEl?.textContent || '');
      oldestTimestamp =
        timeEl?.getAttribute?.('datetime') ||
        timeEl?.getAttribute?.('data-time') ||
        timeEl?.getAttribute?.('data-timestamp') ||
        timeEl?.dataset?.timestamp ||
        timeEl?.dataset?.time ||
        timeEl?.dataset?.createdAt ||
        timeEl?.dataset?.created_at ||
        '';
    }

    const loadMoreCandidates = Array.from(root.querySelectorAll('button, a, div, span'))
      .filter((el) => canClick(el) && /加载更多|查看更多|继续加载/.test(normalizeText(el.textContent)) && normalizeText(el.textContent).length <= 14);
    const nextPageCandidates = Array.from(
      root.querySelectorAll('.pagination .next a, .pager .next a, a.next, button.next, [rel="next"]')
    ).filter((el) => canClick(el));

    let hasNoMoreMarker = false;
    const noMoreElements = root.querySelectorAll('.home__timeline__no-more, .timeline__no-more, .no-more, .list__no-more');
    for (const el of noMoreElements) {
      if (!isVisible(el)) continue;
      const text = normalizeText(el.textContent);
      if (!text || /没有更多|到底了|暂无更多|已显示全部/.test(text)) {
        hasNoMoreMarker = true;
        break;
      }
    }

    return {
      itemCount: feedItems.length,
      hasNoMoreMarker: hasNoMoreMarker && loadMoreCandidates.length === 0 && nextPageCandidates.length === 0,
      hasLoadMore: loadMoreCandidates.length > 0,
      hasNextPage: nextPageCandidates.length > 0,
      oldestTimeText,
      oldestTimestamp
    };
  });
}

async function tryAdvanceFeed(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.home-timeline') || document.body;
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && (el.offsetParent !== null || style.position === 'fixed');
    };
    const canClick = (el) => isVisible(el) && !el.disabled && !el.classList.contains('disabled');

    const loadMoreCandidates = Array.from(root.querySelectorAll('button, a, div, span')).filter((el) => {
      if (!canClick(el)) return false;
      const text = normalizeText(el.textContent);
      return text.length > 0 && text.length <= 14 && /加载更多|查看更多|继续加载/.test(text);
    });
    for (const el of loadMoreCandidates) {
      el.click();
      return { advanced: true, action: 'load_more' };
    }

    const nextPageCandidates = Array.from(
      root.querySelectorAll('.pagination .next a, .pager .next a, a.next, button.next, [rel="next"]')
    );
    for (const el of nextPageCandidates) {
      if (!canClick(el)) continue;
      el.click();
      return { advanced: true, action: 'next_page' };
    }

    return { advanced: false, action: 'none' };
  });
}

async function extractFollowingPosts(page) {
  return page.evaluate(() => {
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const nodes = document.querySelectorAll('.home-timeline .timeline__item, .home-timeline .status-item, .timeline__item, .status-item, .container__item, [data-testid="status"], article, .item');
    const posts = [];
    const timePattern = /(\d+\s*(?:小时|小?时|小|分钟|分|天|日)(?:前)?|刚刚|今天\s*\d{0,2}:\d{0,2}|今天|昨日\s*\d{0,2}:\d{0,2}|昨日|昨天\s*\d{0,2}:\d{0,2}|昨天|前天\s*\d{0,2}:\d{0,2}|前天|\d{1,2}-\d{1,2}(?:\s*\d{1,2}:\d{1,2})?|\d{4}-\d{1,2}-\d{1,2})/;

    nodes.forEach((node) => {
      const userEl = node.querySelector('.user-name, .username, .author, .name, a[href^="/u/"], a[href*="//xueqiu.com/u/"]');
      let user = normalizeText(userEl?.textContent || '');
      if (user.includes('·')) user = user.split('·')[0].trim();

      let profileUrl = userEl?.getAttribute?.('href') || '';
      if (profileUrl.startsWith('/')) profileUrl = `https://xueqiu.com${profileUrl}`;
      if (profileUrl.startsWith('//')) profileUrl = `https:${profileUrl}`;
      if (profileUrl.startsWith('http://')) profileUrl = `https://${profileUrl.slice('http://'.length)}`;

      const contentEl = node.querySelector('.timeline__item__content, .status__content, .description, .content, .timeline__item__title, .article, .detail');
      let content = normalizeText(contentEl?.textContent || '');
      if (!content) content = normalizeText(node.textContent || '');
      if (!content || content.length < 10) return;

      const timeEl = node.querySelector('a.date-and-source, .date-and-source, time, .time, .subinfo, .status__time, .created_at, .date');
      let timeText = normalizeText(timeEl?.textContent || '');
      if (!timeText) {
        const match = (node.textContent || '').match(timePattern);
        timeText = match ? normalizeText(match[0]) : '';
      }

      const timestamp =
        timeEl?.getAttribute?.('datetime') ||
        timeEl?.getAttribute?.('data-time') ||
        timeEl?.getAttribute?.('data-timestamp') ||
        timeEl?.dataset?.timestamp ||
        timeEl?.dataset?.time ||
        timeEl?.dataset?.createdAt ||
        timeEl?.dataset?.created_at ||
        '';

      const linkSelectors = [
        'a.date-and-source[href]',
        'a[data-id][href]',
        'a[href*="/status/"]',
        'a[href*="/statuses/"]',
        'a[href^="/u/"][href*="/"]',
        'a[href^="/"]',
        'a[href*="https://xueqiu.com"]'
      ];
      let url = '';
      for (const selector of linkSelectors) {
        const link = node.querySelector(selector);
        if (!link) continue;
        let href = link.getAttribute('href') || link.href || '';
        if (!href) continue;
        if (href.startsWith('/')) href = `https://xueqiu.com${href}`;
        if (href.startsWith('//')) href = `https:${href}`;
        if (href.startsWith('http://')) href = `https://${href.slice('http://'.length)}`;
        url = href;
        if (/xueqiu\.com\/\d{4,}\/\d+/i.test(href) || /\/status(?:es)?\//i.test(href)) {
          break;
        }
      }

      posts.push({
        user,
        profileUrl,
        content,
        time: timeText,
        timestamp,
        url
      });
    });

    return posts;
  });
}

function dedupePosts(posts) {
  const seen = new Set();
  const deduped = [];
  for (const post of posts) {
    const key = post.url || `${post.user}|${post.time}|${String(post.content || '').slice(0, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(post);
  }
  return deduped;
}

function escapeMarkdownText(value) {
  return String(value || '')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('`', '\\`')
    .replaceAll('\n', ' ')
    .trim();
}

function summarizeByExpert(posts) {
  const map = new Map();
  for (const post of posts) {
    const key = post.profileUrl || post.user || '未知用户';
    if (!map.has(key)) {
      map.set(key, {
        user: post.user || '未知用户',
        profileUrl: post.profileUrl || '',
        count: 0,
        latest: '',
        latestTs: 0,
        oldest: '',
        oldestTs: Number.MAX_SAFE_INTEGER
      });
    }
    const row = map.get(key);
    row.count += 1;
    const ts = typeof post.timestamp === 'number' ? post.timestamp : 0;
    if (ts > 0) {
      if (ts > row.latestTs) {
        row.latestTs = ts;
        row.latest = post.timeISO || post.time || '';
      }
      if (ts < row.oldestTs) {
        row.oldestTs = ts;
        row.oldest = post.timeISO || post.time || '';
      }
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

function saveResults(payload, timestampMinute) {
  const jsonPath = path.join(OUTPUT_DIR, `experts_3d_${timestampMinute}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2));

  const mdPath = path.join(OUTPUT_DIR, `experts_3d_${timestampMinute}.md`);
  const mdLines = [
    '# 雪球达人最近3天消息抓取',
    '',
    `- 抓取时间: ${payload.crawlTime}`,
    `- 抓取时间(ISO): ${payload.crawlTimeISO}`,
    `- 时间范围: 最近 ${payload.settings.days} 天`,
    `- 总消息数: ${payload.totalPosts}`,
    `- 达人数: ${payload.totalExperts}`,
    `- 加载过程: steps=${payload.meta.steps}, stopReason=${payload.meta.stopReason}`,
    `- 末页检测: hasLoadMore=${payload.meta.endHasLoadMore}, hasNextPage=${payload.meta.endHasNextPage}, hasNoMoreMarker=${payload.meta.endHasNoMoreMarker}`,
    '',
    '## 达人汇总',
    '',
    '| 达人 | 消息数 | 最新时间 | 最早时间 | 主页 |',
    '| --- | ---: | --- | --- | --- |'
  ];

  payload.experts.forEach((expert) => {
    const profile = expert.profileUrl ? `[主页](${expert.profileUrl})` : '';
    mdLines.push(
      `| ${escapeMarkdownText(expert.user)} | ${expert.count} | ${escapeMarkdownText(expert.latest)} | ${escapeMarkdownText(expert.oldest)} | ${profile} |`
    );
  });

  mdLines.push('', '## 消息明细', '', '| # | 达人 | 时间 | 内容 | 链接 |', '| ---: | --- | --- | --- | --- |');
  payload.posts.forEach((post, idx) => {
    const timeDisplay = post.time || post.timeISO || '';
    const link = post.url ? `[原文](${post.url})` : '';
    mdLines.push(
      `| ${idx + 1} | ${escapeMarkdownText(post.user)} | ${escapeMarkdownText(timeDisplay)} | ${escapeMarkdownText(post.content)} | ${link} |`
    );
  });

  fs.writeFileSync(mdPath, `${mdLines.join('\n')}\n`);
  return { jsonPath, mdPath };
}

async function collectExpertsPosts(page, options) {
  const { days, maxSteps } = options;
  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const buffer = [];
  let stopReason = 'max_steps';
  let steps = 0;
  let stagnationRounds = 0;
  let previousOldest = null;

  await page.evaluate(() => {
    window.scrollBy(0, window.innerHeight * 1.2);
  });
  await wait(1200);

  for (let i = 0; i < maxSteps; i++) {
    steps += 1;
    const stateBefore = await inspectFeedState(page);
    const rawPosts = await extractFollowingPosts(page);
    let added = 0;

    for (const item of rawPosts) {
      const normalized = normalizeTime(item.time, item.timestamp);
      if (!normalized || normalized.timestamp < cutoffMs) continue;
      buffer.push({
        type: '关注',
        user: normalizeText(item.user),
        profileUrl: toAbsoluteUrl(item.profileUrl),
        content: normalizeText(item.content),
        time: normalizeText(item.time),
        timeISO: normalized.iso,
        timestamp: normalized.timestamp,
        url: toAbsoluteUrl(item.url),
        collectedAt: new Date().toISOString()
      });
      added += 1;
    }

    const oldest = normalizeTime(stateBefore.oldestTimeText, stateBefore.oldestTimestamp);
    if (oldest && oldest.timestamp < cutoffMs) {
      stopReason = 'covered_days';
      break;
    }
    if (stateBefore.hasNoMoreMarker) {
      stopReason = 'no_more_marker';
      break;
    }

    const advance = await tryAdvanceFeed(page);

    await page.evaluate(() => {
      const doc = document.documentElement;
      const body = document.body;
      const target = Math.max(doc?.scrollHeight || 0, body?.scrollHeight || 0);
      window.scrollTo(0, target);
      window.scrollBy(0, window.innerHeight * 0.35);
    });
    await wait(advance.advanced ? 2400 : 1700);

    const stateAfter = await inspectFeedState(page);
    const afterOldest = normalizeTime(stateAfter.oldestTimeText, stateAfter.oldestTimestamp);
    const movedOlder =
      !!previousOldest &&
      !!afterOldest &&
      afterOldest.timestamp < (previousOldest - 60 * 1000);
    previousOldest = afterOldest?.timestamp || previousOldest;

    if (added > 0 || movedOlder || stateAfter.itemCount > stateBefore.itemCount) {
      stagnationRounds = 0;
    } else {
      stagnationRounds += 1;
    }
    if (stagnationRounds >= 5 && !stateAfter.hasLoadMore && !stateAfter.hasNextPage && !advance.advanced) {
      stopReason = 'stagnated_scroll_end';
      break;
    }
  }

  const deduped = dedupePosts(buffer).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  const endState = await inspectFeedState(page);
  return {
    posts: deduped,
    meta: {
      stopReason,
      steps,
      endHasLoadMore: endState.hasLoadMore,
      endHasNextPage: endState.hasNextPage,
      endHasNoMoreMarker: endState.hasNoMoreMarker,
      endItemCount: endState.itemCount,
      endOldestTimeText: endState.oldestTimeText || ''
    }
  };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const timestampMinute = getTimestampMinuteString();

  console.log('🚀 开始抓取雪球达人消息（关注）');
  console.log(`📅 时间范围: 最近 ${args.days} 天`);
  console.log(`🧠 最大翻页步数: ${args.maxSteps}`);

  const browser = await chromium.launchPersistentContext(USER_DATA_DIR, withChromiumPersistentOptions({
    headless: args.headless,
    viewport: { width: 1400, height: 900 },
    args: ['--disable-blink-features=AutomationControlled']
  }));

  const page = browser.pages()[0] || await browser.newPage();

  try {
    const ok = await safeGoto(page, 'https://xueqiu.com/');
    if (!ok) throw new Error('无法打开雪球首页');
    await wait(3500);

    const clicked = await clickFollowingTab(page);
    if (!clicked) throw new Error('未找到“关注”Tab');
    await wait(3000);

    const filterResult = await ensureTimelineAllFilter(page);
    console.log(`🔎 关注筛选: ${filterResult.reason || 'unknown'}`);
    await wait(filterResult.clicked ? 2200 : 1200);

    const { posts, meta } = await collectExpertsPosts(page, {
      days: args.days,
      maxSteps: args.maxSteps
    });

    if (args.saveHtml) {
      const htmlPath = path.join(OUTPUT_DIR, `experts_3d_${timestampMinute}.html`);
      fs.writeFileSync(htmlPath, await page.content());
      console.log(`🧾 HTML: ${htmlPath}`);
    }

    const experts = summarizeByExpert(posts);
    const payload = {
      crawlTime: new Date().toLocaleString('zh-CN'),
      crawlTimeISO: new Date().toISOString(),
      settings: {
        days: args.days,
        maxSteps: args.maxSteps,
        headless: args.headless,
        saveHtml: args.saveHtml
      },
      totalPosts: posts.length,
      totalExperts: experts.length,
      meta,
      experts,
      posts
    };

    const paths = saveResults(payload, timestampMinute);
    console.log('\n🎉 抓取完成');
    console.log(`📊 达人: ${payload.totalExperts}, 消息: ${payload.totalPosts}`);
    console.log(`💾 JSON: ${paths.jsonPath}`);
    console.log(`📝 MD  : ${paths.mdPath}`);
  } finally {
    await wait(1200);
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`❌ 失败: ${error.message}`);
  process.exitCode = 1;
});
