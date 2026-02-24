import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { withChromiumPersistentOptions } from './playwright-launch.js';

const OUTPUT_DIR = './xueqiu-data';
const USER_DATA_DIR = path.resolve('./chrome-debug-data');
const DEFAULT_LIMIT = 10;
const DEFAULT_MAX_STEPS = 500;
const DEFAULT_DAYS = 3;
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function parseCliArgs(argv) {
  const args = {
    limit: DEFAULT_LIMIT,
    days: DEFAULT_DAYS,
    maxSteps: DEFAULT_MAX_STEPS,
    headless: false,
    saveHtml: true,
    fullContent: false,
    fullContentLimit: 0
  };

  for (const arg of argv) {
    if (arg.startsWith('--limit=')) {
      const n = parseInt(arg.slice('--limit='.length), 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 50) {
        args.limit = n;
      }
      continue;
    }
    if (arg.startsWith('--days=')) {
      const n = parseInt(arg.slice('--days='.length), 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 60) {
        args.days = n;
      }
      continue;
    }
    if (arg.startsWith('--max-steps=')) {
      const n = parseInt(arg.slice('--max-steps='.length), 10);
      if (!Number.isNaN(n) && n >= 5 && n <= 500) {
        args.maxSteps = n;
      }
      continue;
    }
    if (arg === '--headless') {
      args.headless = true;
      continue;
    }
    if (arg === '--no-save-html') {
      args.saveHtml = false;
      continue;
    }
    if (arg === '--full-content') {
      args.fullContent = true;
      continue;
    }
    if (arg.startsWith('--full-content-limit=')) {
      const n = parseInt(arg.slice('--full-content-limit='.length), 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 2000) {
        args.fullContentLimit = n;
      }
      continue;
    }
  }

  return args;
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

function getTimestampMinuteString() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${mi}`;
}

function sanitizeFilePart(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|#]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 40);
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
  const now = Date.now();
  return {
    iso: new Date(ms).toISOString(),
    timestamp: ms,
    isRecent3Days: ms <= now && (now - ms) <= THREE_DAYS_MS
  };
}

async function safeGoto(page, url, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
      return true;
    } catch (e) {
      console.log(`  跳转失败重试 ${i + 1}/${retries}: ${e.message}`);
      await wait(1800);
    }
  }
  return false;
}

async function extractPostDetail(page, postUrl) {
  const opened = await safeGoto(page, postUrl, 2);
  if (!opened) return null;
  await wait(1800);

  return page.evaluate(() => {
    const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const textOf = (el) => {
      if (!el) return '';
      const raw = el.innerText || el.textContent || '';
      return normalizeText(raw);
    };

    const titleEl = document.querySelector('h1, .article__hd h1, .article__title, .status__title, .title');
    const title = normalizeText(titleEl?.textContent || document.title || '');

    const selectors = [
      '.article__bd__detail',
      '.article__bd',
      '.article-content',
      '.status__content',
      '.timeline__item__content',
      '.detail__content',
      '.content',
      'article'
    ];

    let bestContent = '';
    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      for (const node of nodes) {
        if (!isVisible(node)) continue;
        const text = textOf(node);
        if (text.length > bestContent.length) {
          bestContent = text;
        }
      }
      if (bestContent.length >= 1000) break;
    }

    if (bestContent.length < 80) {
      const metaDescription = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
      const fallback = normalizeText(metaDescription);
      if (fallback.length > bestContent.length) {
        bestContent = fallback;
      }
    }

    return {
      title,
      content: bestContent,
      contentLength: bestContent.length
    };
  });
}

async function enrichPostsWithFullContent(page, posts, options = {}) {
  const { enabled = false, limit = 0 } = options;
  if (!enabled) return { posts, processed: 0, enriched: 0 };

  const candidates = posts.filter((post) => Boolean(post?.url));
  const queue = limit > 0 ? candidates.slice(0, limit) : candidates;

  let processed = 0;
  let enriched = 0;
  for (const post of queue) {
    processed += 1;
    const detail = await extractPostDetail(page, post.url);
    if (!detail?.content) {
      post.contentSource = post.contentSource || 'list';
      continue;
    }
    const currentLen = String(post.content || '').length;
    const nextLen = detail.contentLength || detail.content.length;
    if (nextLen >= Math.max(120, currentLen + 20)) {
      if (!post.contentExcerpt) {
        post.contentExcerpt = post.content;
      }
      post.content = detail.content;
      post.contentSource = 'detail';
      post.detailTitle = detail.title || '';
      enriched += 1;
    } else {
      post.contentSource = post.contentSource || 'list';
    }
    await wait(600);
  }

  return { posts, processed, enriched };
}

async function extractHomeHotTopics(page, limit) {
  return page.evaluate((topN) => {
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const absUrl = (href) => {
      const raw = String(href || '').trim();
      if (!raw) return '';
      if (raw.startsWith('https://')) return raw;
      if (raw.startsWith('http://')) return `https://${raw.slice('http://'.length)}`;
      if (raw.startsWith('//')) return `https:${raw}`;
      if (raw.startsWith('/')) return `https://xueqiu.com${raw}`;
      return '';
    };
    const parseRank = (value) => {
      const m = String(value || '').match(/\d+/);
      if (!m) return null;
      const n = parseInt(m[0], 10);
      return Number.isNaN(n) ? null : n;
    };
    const looksLikeTopicLink = (href) => /\/k\?q=%23|\/hashtag\//.test(href || '');
    const byHeader = [];
    const headers = Array.from(document.querySelectorAll('h1, h2, h3, h4, .title, .board__title'))
      .filter(el => normalizeText(el.textContent) === '热门话题');

    for (const header of headers) {
      const container = header.closest('.board, .stock-hot__container, .topic-hot__container, section, article, div');
      if (!container) continue;

      const rows = Array.from(container.querySelectorAll('tr'));
      for (const row of rows) {
        const tds = row.querySelectorAll('td');
        if (tds.length < 2) continue;
        const rank = parseRank(normalizeText(tds[0]?.textContent));
        const link = tds[1].querySelector('a[href]') || row.querySelector('a[href]');
        if (!link) continue;
        const title = normalizeText(link.textContent);
        const sourceUrl = absUrl(link.getAttribute('href'));
        if (!title || !sourceUrl || !looksLikeTopicLink(sourceUrl)) continue;
        byHeader.push({ rank, title, sourceUrl });
      }
      if (byHeader.length >= topN) break;
    }

    const fallback = [];
    const allLinks = Array.from(document.querySelectorAll('a[href]'));
    for (const link of allLinks) {
      const title = normalizeText(link.textContent);
      const sourceUrl = absUrl(link.getAttribute('href'));
      if (!title || !sourceUrl || !looksLikeTopicLink(sourceUrl)) continue;
      fallback.push({ rank: null, title, sourceUrl });
    }

    const merged = [...byHeader, ...fallback];
    const deduped = [];
    const seen = new Set();
    for (const item of merged) {
      const key = `${item.title}::${item.sourceUrl}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
      if (deduped.length >= topN) break;
    }

    return deduped.map((item, idx) => ({
      rank: item.rank || idx + 1,
      title: item.title,
      sourceUrl: item.sourceUrl
    }));
  }, limit);
}

async function ensureLatestTab(page) {
  return page.evaluate(() => {
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const hasActiveState = (el) => {
      if (!el) return false;
      const className = el.className || '';
      if (typeof className === 'string' && /(active|selected|current|checked|on)/i.test(className)) {
        return true;
      }
      return el.getAttribute?.('aria-selected') === 'true' || el.getAttribute?.('aria-checked') === 'true';
    };
    const candidates = Array.from(document.querySelectorAll('a, button, [role="button"]'))
      .filter(el => normalizeText(el.textContent) === '最新');
    if (candidates.length === 0) return { found: false, clicked: false, reason: 'not_found' };
    const target = candidates[0];
    if (hasActiveState(target) || hasActiveState(target.parentElement)) {
      return { found: true, clicked: false, reason: 'already_latest' };
    }
    target.click();
    return { found: true, clicked: true, reason: 'clicked_latest' };
  });
}

async function inspectTopicLoadState(page) {
  return page.evaluate(() => {
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && (el.offsetParent !== null || style.position === 'fixed');
    };
    const canClick = (el) => isVisible(el) && !el.disabled && !el.classList.contains('disabled');

    const items = document.querySelectorAll('.timeline__item, .status-item, article');
    const lastItem = items.length > 0 ? items[items.length - 1] : null;
    const timeEl = lastItem?.querySelector('a.date-and-source, .date-and-source, time, .time, .subinfo, .status__time, .created_at, .date');
    const oldestTimeText = normalizeText(timeEl?.textContent || '');
    const oldestTimestamp =
      timeEl?.getAttribute?.('datetime') ||
      timeEl?.getAttribute?.('data-time') ||
      timeEl?.getAttribute?.('data-timestamp') ||
      timeEl?.dataset?.timestamp ||
      timeEl?.dataset?.time ||
      timeEl?.dataset?.createdAt ||
      timeEl?.dataset?.created_at ||
      '';

    const loadMoreCandidates = Array.from(document.querySelectorAll('button, a, div, span'))
      .filter(el => canClick(el) && /加载更多|查看更多|继续加载/.test(normalizeText(el.textContent)) && normalizeText(el.textContent).length <= 14);

    const nextPageCandidates = Array.from(
      document.querySelectorAll('a.pagination__next, .pagination .next a, .pager .next a, a.next, button.next, [rel="next"], a[aria-label="下一页"], a[title="下一页"]')
    ).filter(el => canClick(el) && !/(disabled|is-disabled)/i.test(String(el.className || '')));

    let hasNoMoreMarker = false;
    const noMoreElements = document.querySelectorAll('.timeline__empty, .home__timeline__no-more, .timeline__no-more, .no-more, .list__no-more');
    for (const el of noMoreElements) {
      if (!isVisible(el)) continue;
      const text = normalizeText(el.textContent);
      if (!text || /没有更多|到底了|暂无更多|已显示全部|暂无内容/.test(text)) {
        hasNoMoreMarker = true;
        break;
      }
    }

    const currentPageEl = document.querySelector('.pagination .active, .pagination .current, .pagination .selected, .pager .active');
    const currentPageText = normalizeText(currentPageEl?.textContent || '');
    const paginationText = normalizeText(document.querySelector('.pagination, .pager')?.textContent || '');

    return {
      itemCount: items.length,
      hasLoadMore: loadMoreCandidates.length > 0,
      hasNextPage: nextPageCandidates.length > 0,
      hasNoMoreMarker: hasNoMoreMarker && loadMoreCandidates.length === 0 && nextPageCandidates.length === 0,
      oldestTimeText,
      oldestTimestamp,
      currentPageText,
      paginationText
    };
  });
}

async function tryAdvanceTopicPage(page) {
  return page.evaluate(() => {
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && (el.offsetParent !== null || style.position === 'fixed');
    };
    const canClick = (el) => isVisible(el) && !el.disabled && !el.classList.contains('disabled');

    const nextCandidates = Array.from(
      document.querySelectorAll('a.pagination__next, .pagination .next a, .pager .next a, a.next, button.next, [rel="next"], a[aria-label="下一页"], a[title="下一页"]')
    ).filter(el => canClick(el) && !/(disabled|is-disabled)/i.test(String(el.className || '')));
    for (const el of nextCandidates) {
      el.click();
      return { advanced: true, action: 'next_page', label: normalizeText(el.textContent) || '下一页' };
    }

    const loadMoreCandidates = Array.from(document.querySelectorAll('button, a, div, span')).filter(el => {
      if (!canClick(el)) return false;
      const text = normalizeText(el.textContent);
      return text.length > 0 && text.length <= 14 && /加载更多|查看更多|继续加载/.test(text);
    });
    for (const el of loadMoreCandidates) {
      el.click();
      return { advanced: true, action: 'load_more', label: normalizeText(el.textContent) || '加载更多' };
    }

    return { advanced: false, action: 'none', label: '' };
  });
}

async function extractTopicPosts(page) {
  return page.evaluate(() => {
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const nodes = document.querySelectorAll('.timeline__item, .status-item, article');
    const posts = [];
    const timePattern = /(\d+\s*(?:小时|小?时|小|分钟|分|天|日)(?:前)?|刚刚|今天\s*\d{0,2}:\d{0,2}|今天|昨日\s*\d{0,2}:\d{0,2}|昨日|昨天\s*\d{0,2}:\d{0,2}|昨天|前天\s*\d{0,2}:\d{0,2}|前天|\d{1,2}-\d{1,2}(?:\s*\d{1,2}:\d{1,2})?|\d{4}-\d{1,2}-\d{1,2})/;

    nodes.forEach(node => {
      const userEl = node.querySelector('.user-name, .username, .author, .name, a[href^="/u/"], a[href*="//xueqiu.com/u/"]');
      let user = normalizeText(userEl?.textContent || '');
      if (user.includes('·')) {
        user = user.split('·')[0].trim();
      }
      let profileUrl = userEl?.getAttribute?.('href') || '';
      if (profileUrl.startsWith('/')) {
        profileUrl = `https://xueqiu.com${profileUrl}`;
      } else if (profileUrl.startsWith('//')) {
        profileUrl = `https:${profileUrl}`;
      }

      const contentEl = node.querySelector('.timeline__item__content, .status__content, .description, .content, .timeline__item__title');
      let content = normalizeText(contentEl?.textContent || '');
      if (!content) {
        content = normalizeText(node.textContent || '');
      }
      if (!content) return;

      const timeEl = node.querySelector('a.date-and-source, .date-and-source, time, .time, .subinfo, .status__time, .created_at, .date');
      let timeText = normalizeText(timeEl?.textContent || '');
      if (!timeText) {
        const m = (node.textContent || '').match(timePattern);
        timeText = m ? normalizeText(m[0]) : '';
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
        'a[href*="/status/"]',
        'a[href*="/statuses/"]',
        'a[data-id][href]',
        'a[href^="/u/"][href*="/"]',
        'a[href^="/"]',
        'a[href*="https://xueqiu.com"]'
      ];
      let postUrl = '';
      for (const selector of linkSelectors) {
        const link = node.querySelector(selector);
        if (!link) continue;
        let href = link.getAttribute('href') || link.href || '';
        if (!href) continue;
        if (href.startsWith('/')) {
          href = `https://xueqiu.com${href}`;
        } else if (href.startsWith('//')) {
          href = `https:${href}`;
        } else if (href.startsWith('http://')) {
          href = `https://${href.slice('http://'.length)}`;
        }
        postUrl = href;
        if (/\/status(?:es)?\//i.test(href) || /xueqiu\.com\/\d{4,}\/\d+/i.test(href)) {
          break;
        }
      }

      posts.push({
        user,
        profileUrl,
        content,
        time: timeText,
        timestamp,
        url: postUrl
      });
    });

    return posts;
  });
}

function dedupePosts(posts) {
  const seen = new Set();
  const list = [];
  for (const post of posts) {
    const key = post.url || `${post.user}|${post.time}|${(post.content || '').slice(0, 80)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(post);
  }
  return list;
}

function escapeMarkdownText(value) {
  return String(value || '')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('`', '\\`')
    .replaceAll('\n', ' ')
    .trim();
}

function summarizeTopic(posts) {
  const users = new Set(posts.map(p => p.user).filter(Boolean));
  const withTime = posts.filter(p => p.timestamp && !Number.isNaN(p.timestamp));
  let latestTimeISO = '';
  let oldestTimeISO = '';
  if (withTime.length > 0) {
    const sorted = [...withTime].sort((a, b) => b.timestamp - a.timestamp);
    latestTimeISO = sorted[0].timeISO || '';
    oldestTimeISO = sorted[sorted.length - 1].timeISO || '';
  }
  return {
    postCount: posts.length,
    uniqueUsers: users.size,
    latestTimeISO,
    oldestTimeISO
  };
}

async function collectTopicDiscussions(page, topic, options) {
  const {
    days,
    maxSteps
  } = options;
  const cutoffMs = days > 0 ? (Date.now() - days * 24 * 60 * 60 * 1000) : 0;
  const buffer = [];
  const visitedMarkers = new Set();
  let stopReason = 'max_steps';
  let steps = 0;
  let repeatedNoProgress = 0;

  const latestFilter = await ensureLatestTab(page);
  if (latestFilter.clicked) {
    await wait(2200);
  }

  for (let i = 0; i < maxSteps; i++) {
    steps += 1;
    const stateBefore = await inspectTopicLoadState(page);
    const marker = `${stateBefore.currentPageText}|${stateBefore.itemCount}|${stateBefore.oldestTimeText}|${stateBefore.paginationText}`;
    visitedMarkers.add(marker);

    const rawPosts = await extractTopicPosts(page);
    let addedCount = 0;
    for (const item of rawPosts) {
      const normalized = normalizeTime(item.time, item.timestamp);
      if (days > 0) {
        if (!normalized) continue;
        if (normalized.timestamp < cutoffMs) continue;
      }
      buffer.push({
        ...item,
        timeISO: normalized?.iso || '',
        timestamp: normalized?.timestamp || null,
        topicRank: topic.rank,
        topicTitle: topic.title,
        topicUrl: topic.sourceUrl,
        topicLandingUrl: page.url(),
        collectedAt: new Date().toISOString()
      });
      addedCount += 1;
    }

    const oldestNormalized = normalizeTime(stateBefore.oldestTimeText, stateBefore.oldestTimestamp);
    if (days > 0 && oldestNormalized && oldestNormalized.timestamp < cutoffMs) {
      stopReason = 'covered_days';
      break;
    }

    if (stateBefore.hasNoMoreMarker) {
      stopReason = 'no_more_marker';
      break;
    }

    const advance = await tryAdvanceTopicPage(page);
    if (!advance.advanced) {
      stopReason = stateBefore.hasLoadMore || stateBefore.hasNextPage ? 'cannot_advance' : 'no_more_controls';
      break;
    }

    await page.evaluate(() => {
      const doc = document.documentElement;
      const body = document.body;
      const target = Math.max(doc?.scrollHeight || 0, body?.scrollHeight || 0);
      window.scrollTo(0, target);
    });
    await wait(2400);

    const stateAfter = await inspectTopicLoadState(page);
    const afterMarker = `${stateAfter.currentPageText}|${stateAfter.itemCount}|${stateAfter.oldestTimeText}|${stateAfter.paginationText}`;
    const moved = !visitedMarkers.has(afterMarker);
    if (addedCount > 0 || moved) {
      repeatedNoProgress = 0;
    } else {
      repeatedNoProgress += 1;
    }
    if (repeatedNoProgress >= 3) {
      stopReason = 'stagnated';
      break;
    }
  }

  const deduped = dedupePosts(buffer);
  const summary = summarizeTopic(deduped);
  const endState = await inspectTopicLoadState(page);

  return {
    posts: deduped,
    meta: {
      stopReason,
      steps,
      latestFilterAction: latestFilter.reason,
      endHasLoadMore: endState.hasLoadMore,
      endHasNextPage: endState.hasNextPage,
      endHasNoMoreMarker: endState.hasNoMoreMarker,
      endItemCount: endState.itemCount,
      endOldestTimeText: endState.oldestTimeText,
      ...summary
    }
  };
}

function saveResults(payload, timestampMinute) {
  const jsonPath = path.join(OUTPUT_DIR, `hot_topics_discussions_${timestampMinute}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2));

  const mdPath = path.join(OUTPUT_DIR, `hot_topics_discussions_${timestampMinute}.md`);
  const mdLines = [
    `# 雪球热门话题讨论抓取`,
    ``,
    `- 抓取时间: ${payload.crawlTime}`,
    `- 抓取时间(ISO): ${payload.crawlTimeISO}`,
    `- 话题数: ${payload.topicCount}`,
    `- 讨论总条数: ${payload.totalPosts}`,
    `- 配置: \`limit=${payload.settings?.limit}\` \`days=${payload.settings?.days}\` \`maxSteps=${payload.settings?.maxSteps}\` \`headless=${payload.settings?.headless}\` \`saveHtml=${payload.settings?.saveHtml}\``,
    ``,
    `## 话题总览`,
    ``,
    `| 排名 | 话题 | 帖子数 | 用户数 | stopReason | sourceUrl |`,
    `| --- | --- | ---: | ---: | --- | --- |`
  ];

  for (const topic of payload.topics) {
    mdLines.push(
      `| ${topic.rank} | ${escapeMarkdownText(topic.title)} | ${topic.meta.postCount} | ${topic.meta.uniqueUsers} | ${escapeMarkdownText(topic.meta.stopReason)} | [链接](${topic.sourceUrl}) |`
    );
  }

  for (const topic of payload.topics) {
    mdLines.push(
      ``,
      `## [${topic.rank}] ${escapeMarkdownText(topic.title)}`,
      ``,
      `- 来源: [${topic.sourceUrl}](${topic.sourceUrl})`,
      `- 落地页: [${topic.landingUrl || 'N/A'}](${topic.landingUrl || topic.sourceUrl})`,
      `- 抓取结果: ${topic.meta.postCount} 条帖子 / ${topic.meta.uniqueUsers} 个用户`,
      `- 加载过程: steps=${topic.meta.steps}, stopReason=${topic.meta.stopReason}`,
      `- 末页检测: hasLoadMore=${topic.meta.endHasLoadMore}, hasNextPage=${topic.meta.endHasNextPage}, hasNoMoreMarker=${topic.meta.endHasNoMoreMarker}`,
      `- 时间范围: latest=${topic.meta.latestTimeISO || 'N/A'}, oldest=${topic.meta.oldestTimeISO || 'N/A'}`,
      ``,
      `### 帖子明细（最多展示 80 条）`,
      ``,
      `| # | 用户 | 时间 | 内容 | 链接 |`,
      `| ---: | --- | --- | --- | --- |`
    );
    topic.posts.slice(0, 80).forEach((post, idx) => {
      const timeDisplay = post.time || post.timeISO || '';
      const content = escapeMarkdownText(post.content);
      const urlCell = post.url ? `[原文](${post.url})` : '';
      mdLines.push(
        `| ${idx + 1} | ${escapeMarkdownText(post.user)} | ${escapeMarkdownText(timeDisplay)} | ${content} | ${urlCell} |`
      );
    });
  }

  fs.writeFileSync(mdPath, `${mdLines.join('\n')}\n`);
  return { jsonPath, mdPath };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const timestampMinute = getTimestampMinuteString();
  const htmlDir = path.join(OUTPUT_DIR, `hot_topics_pages_${timestampMinute}`);
  if (args.saveHtml && !fs.existsSync(htmlDir)) {
    fs.mkdirSync(htmlDir, { recursive: true });
  }

  console.log('🚀 开始抓取雪球首页热门话题');
  console.log(`🎯 目标话题数: ${args.limit}`);
  console.log(`📅 时间范围: ${args.days > 0 ? `最近${args.days}天` : '不限'}`);
  console.log(`🧠 最大翻页步数: ${args.maxSteps}`);

  const browser = await chromium.launchPersistentContext(USER_DATA_DIR, withChromiumPersistentOptions({
    headless: args.headless,
    viewport: { width: 1400, height: 900 },
    args: ['--disable-blink-features=AutomationControlled']
  }));

  const page = browser.pages()[0] || await browser.newPage();
  const topicResults = [];

  try {
    console.log('\n🌐 访问雪球首页...');
    const ok = await safeGoto(page, 'https://xueqiu.com/');
    if (!ok) {
      throw new Error('无法打开雪球首页');
    }
    await wait(3500);

    if (args.saveHtml) {
      fs.writeFileSync(path.join(htmlDir, 'home.html'), await page.content());
    }

    const topics = await extractHomeHotTopics(page, args.limit);
    if (topics.length === 0) {
      throw new Error('未找到热门话题列表');
    }

    console.log(`✅ 首页识别到 ${topics.length} 个热门话题`);

    for (let i = 0; i < topics.length; i++) {
      const topic = topics[i];
      const idx = i + 1;
      console.log(`\n📌 [${idx}/${topics.length}] ${topic.title}`);
      const topicUrl = toAbsoluteUrl(topic.sourceUrl);
      if (!topicUrl) {
        console.log('  跳过: 话题链接无效');
        continue;
      }
      const opened = await safeGoto(page, topicUrl, 2);
      if (!opened) {
        console.log('  跳过: 页面打开失败');
        continue;
      }
      await wait(3200);

      const collected = await collectTopicDiscussions(page, topic, {
        days: args.days,
        maxSteps: args.maxSteps
      });

      if (args.saveHtml) {
        const pageName = `${String(topic.rank).padStart(2, '0')}_${sanitizeFilePart(topic.title)}.html`;
        fs.writeFileSync(path.join(htmlDir, pageName), await page.content());
      }

      if (args.fullContent) {
        console.log(`  正文提取中: ${args.fullContentLimit > 0 ? `最多 ${args.fullContentLimit} 条` : '全部帖子'}`);
        const fullResult = await enrichPostsWithFullContent(page, collected.posts, {
          enabled: true,
          limit: args.fullContentLimit
        });
        console.log(`  正文提取完成: enriched=${fullResult.enriched}/${fullResult.processed}`);
      }

      const result = {
        rank: topic.rank,
        title: topic.title,
        sourceUrl: topic.sourceUrl,
        landingUrl: page.url(),
        meta: collected.meta,
        posts: collected.posts
      };
      topicResults.push(result);

      console.log(`  抓取完成: ${collected.meta.postCount} 条, 用户 ${collected.meta.uniqueUsers}, stop=${collected.meta.stopReason}, hasNext=${collected.meta.endHasNextPage}`);
    }

    const totalPosts = topicResults.reduce((sum, item) => sum + item.meta.postCount, 0);
    const payload = {
      crawlTime: new Date().toLocaleString('zh-CN'),
      crawlTimeISO: new Date().toISOString(),
      settings: {
        limit: args.limit,
        days: args.days,
        maxSteps: args.maxSteps,
        headless: args.headless,
        saveHtml: args.saveHtml,
        fullContent: args.fullContent,
        fullContentLimit: args.fullContentLimit
      },
      topicCount: topicResults.length,
      totalPosts,
      topics: topicResults
    };

    const paths = saveResults(payload, timestampMinute);
    console.log('\n🎉 抓取完成');
    console.log(`📊 话题: ${payload.topicCount}, 讨论: ${payload.totalPosts}`);
    console.log(`💾 JSON: ${paths.jsonPath}`);
    console.log(`📝 MD  : ${paths.mdPath}`);
    if (args.saveHtml) {
      console.log(`🧾 HTML: ${htmlDir}`);
    }
  } finally {
    await wait(1200);
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`❌ 失败: ${error.message}`);
  process.exitCode = 1;
});
