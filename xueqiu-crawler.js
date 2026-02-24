import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { withChromiumPersistentOptions } from './playwright-launch.js';

const OUTPUT_DIR = './xueqiu-data';
const USER_DATA_DIR = path.resolve('./chrome-debug-data');
const RUN_STATE_FILE = path.join(OUTPUT_DIR, 'last-run-state.json');
const DEFAULT_TAB_FLOW = ['热股榜', '关注', '热门', '7x24'];

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

function normalizeTabName(name) {
  const raw = String(name || '').trim();
  const map = {
    '7*24': '7x24',
    '7X24': '7x24',
    'follow': '关注',
    'following': '关注',
    'hot': '热门',
    'hots': '热门',
    'hotstock': '热股榜',
    'hotstocks': '热股榜'
  };
  return map[raw] || raw;
}

function parseCliArgs(argv) {
  const args = {
    onlyTabs: null,
    focusFailed: false,
    maxLoadSteps: 30
  };

  for (const arg of argv) {
    if (arg.startsWith('--only=')) {
      const values = arg.slice('--only='.length).split(',').map(normalizeTabName).map(v => v.trim()).filter(Boolean);
      args.onlyTabs = values.length > 0 ? values : null;
      continue;
    }
    if (arg === '--focus-failed' || arg === '--retry-failed' || arg === '--skip-success') {
      args.focusFailed = true;
      continue;
    }
    if (arg.startsWith('--max-load-steps=')) {
      const n = parseInt(arg.slice('--max-load-steps='.length), 10);
      if (!Number.isNaN(n) && n >= 5 && n <= 500) {
        args.maxLoadSteps = n;
      }
    }
  }

  return args;
}

function loadRunState() {
  if (!fs.existsSync(RUN_STATE_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(RUN_STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function saveRunState(state) {
  fs.writeFileSync(RUN_STATE_FILE, JSON.stringify(state, null, 2));
}

function resolveTabsToRun(cliArgs, previousState) {
  let tabs = [...DEFAULT_TAB_FLOW];

  if (cliArgs.focusFailed && previousState?.tabs) {
    tabs = DEFAULT_TAB_FLOW.filter(tab => previousState.tabs[tab]?.status === 'failed');
  }
  if (cliArgs.onlyTabs) {
    tabs = cliArgs.onlyTabs.filter(tab => DEFAULT_TAB_FLOW.includes(tab));
  }
  return tabs;
}

function getDateString() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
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
  const cleaned = timeStr.replace(/·.*$/, '').trim();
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
    const [_, label, hourStr, minuteStr] = relativeDayMatch;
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
    // If a pure HH:mm appears to be in the future, treat it as yesterday.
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
    isRecent: ms <= now && (now - ms) <= THREE_DAYS_MS
  };
}

// 滚动加载更多
async function scrollMore(page, times = 5) {
  for (let i = 0; i < times; i++) {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.8));
    await wait(1500);
  }
}

// 带重试的导航
async function safeGoto(page, url, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
      return true;
    } catch (e) {
      console.log(`  重试 ${i + 1}/${retries}...`);
      await wait(2000);
    }
  }
  return false;
}

async function inspectTabLoadState(page, tabName) {
  return page.evaluate((name) => {
    const root = document.querySelector('.home-timeline') || document.body;
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && (el.offsetParent !== null || style.position === 'fixed');
    };
    const canClick = (el) => isVisible(el) && !el.disabled && !el.classList.contains('disabled');
    const hasKeyword = (el, regex, maxLen = 12) => {
      const text = normalizeText(el?.textContent);
      return text.length > 0 && text.length <= maxLen && regex.test(text);
    };
    const timelineItems = root.querySelectorAll('.timeline__item, .status-item');
    const fallbackItems = root.querySelectorAll('.container__item, [data-testid="status"], article, .item');
    const feedItems = timelineItems.length > 0 ? timelineItems : fallbackItems;

    const itemCount = name === '7x24'
      ? root.querySelectorAll('.timeline__live .home__timeline-live__tb tr').length
      : feedItems.length;

    let oldestTimeText = '';
    let oldestTimestamp = '';
    if (name === '7x24') {
      const now = new Date();
      const dayMs = 24 * 60 * 60 * 1000;
      const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const parseDayOffset = (label) => {
        const text = normalizeText(label);
        if (!text) return null;
        if (/^今天$/.test(text)) return 0;
        if (/^(昨天|昨日)$/.test(text)) return 1;
        if (/^前天$/.test(text)) return 2;
        const md = text.match(/(\d{1,2})月(\d{1,2})日/);
        if (!md) return null;
        const month = parseInt(md[1], 10);
        const day = parseInt(md[2], 10);
        let target = new Date(now.getFullYear(), month - 1, day).getTime();
        if (target > todayStartMs) {
          target = new Date(now.getFullYear() - 1, month - 1, day).getTime();
        }
        const delta = Math.floor((todayStartMs - target) / dayMs);
        return delta >= 0 ? delta : null;
      };

      let dayOffset = 0;
      let lastMinutes = null;
      const liveContainers = root.querySelectorAll('.timeline__live');
      for (const container of liveContainers) {
        let currentDay = '';
        const children = Array.from(container.children || []);
        for (const child of children) {
          if (child.classList?.contains('home__timeline-live__hd')) {
            currentDay = normalizeText(child.textContent || '');
            const offset = parseDayOffset(currentDay);
            if (offset !== null) {
              dayOffset = offset;
              lastMinutes = null;
            }
            continue;
          }
          if (!child.classList?.contains('home__timeline-live__tb')) continue;
          const rows = child.querySelectorAll('tr');
          for (const row of rows) {
            const hm = normalizeText(row.querySelector('td')?.textContent || '');
            if (!hm) continue;
            const hmMatch = hm.match(/^(\d{1,2}):(\d{2})$/);
            if (hmMatch) {
              const hour = parseInt(hmMatch[1], 10);
              const minute = parseInt(hmMatch[2], 10);
              const minutesOfDay = hour * 60 + minute;
              if (lastMinutes !== null && minutesOfDay > lastMinutes + 1) {
                dayOffset += 1;
              }
              lastMinutes = minutesOfDay;
              const ts = todayStartMs - dayOffset * dayMs + hour * 60 * 60 * 1000 + minute * 60 * 1000;
              oldestTimestamp = String(ts);
            }
            oldestTimeText = currentDay ? `${currentDay || '今天'} ${hm}` : hm;
          }
        }
      }
    } else if (feedItems.length > 0) {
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
      .filter(el => canClick(el) && hasKeyword(el, /加载更多|查看更多|继续加载/, 14));
    const nextPageCandidates = Array.from(
      root.querySelectorAll('.pagination .next a, .pager .next a, a.next, button.next, [rel="next"]')
    ).filter(el => canClick(el));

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
      itemCount,
      hasNoMoreMarker: hasNoMoreMarker && loadMoreCandidates.length === 0 && nextPageCandidates.length === 0,
      hasLoadMore: loadMoreCandidates.length > 0,
      hasNextPage: nextPageCandidates.length > 0,
      oldestTimeText,
      oldestTimestamp
    };
  }, tabName);
}

async function tryLoadMoreOrNextPage(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.home-timeline') || document.body;
    const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && (el.offsetParent !== null || style.position === 'fixed');
    };
    const canClick = (el) => isVisible(el) && !el.disabled && !el.classList.contains('disabled');

    const clickFirst = (elements) => {
      for (const el of elements) {
        if (!canClick(el)) continue;
        const label = normalizeText(el.textContent) || el.className || el.tagName;
        el.click();
        return label;
      }
      return '';
    };

    const loadMoreCandidates = Array.from(root.querySelectorAll('button, a, div, span')).filter(el => {
      if (!canClick(el)) return false;
      const text = normalizeText(el.textContent);
      return text.length > 0 && text.length <= 14 && /加载更多|查看更多|继续加载/.test(text);
    });
    let action = clickFirst(loadMoreCandidates);
    if (action) {
      return { clicked: true, action };
    }

    const nextPageCandidates = Array.from(
      root.querySelectorAll('.pagination .next a, .pager .next a, a.next, button.next, [rel="next"]')
    );
    action = clickFirst(nextPageCandidates);
    return { clicked: !!action, action };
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
      if (typeof className === 'string' && /(active|selected|current|checked|on)/i.test(className)) {
        return true;
      }
      return el.getAttribute?.('aria-selected') === 'true' || el.getAttribute?.('aria-checked') === 'true';
    };
    const tagRoot = document.querySelector('.home-timeline .timeline__tab__tags');
    if (!tagRoot) return { found: false, clicked: false, reason: 'tag_root_not_found' };
    const filterNodes = Array.from(tagRoot.querySelectorAll('a, button, [role="button"]'));
    if (filterNodes.length === 0) return { found: false, clicked: false, reason: 'no_filter_options' };
    const allCandidates = filterNodes
      .filter(el => isClickable(el) && normalizeText(el.textContent) === '全部');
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

async function smartLoadTab(page, tabName, options = {}) {
  const {
    maxSteps = 30,
    stagnationLimit = 3,
    stopWhenCoveredThreeDays = false,
    minStepsBeforeStableStop = 0
  } = options;
  let stagnationRounds = 0;
  let peakCount = 0;
  let reason = 'max_steps';
  let steps = 0;

  for (let i = 0; i < maxSteps; i++) {
    steps += 1;
    const before = await inspectTabLoadState(page, tabName);
    peakCount = Math.max(peakCount, before.itemCount);
    if (before.hasNoMoreMarker) {
      reason = 'no_more_marker';
      break;
    }

    const action = await tryLoadMoreOrNextPage(page);
    await page.evaluate(() => {
      const doc = document.documentElement;
      const body = document.body;
      const target = Math.max(
        doc?.scrollHeight || 0,
        body?.scrollHeight || 0
      );
      window.scrollTo(0, target);
      window.scrollBy(0, window.innerHeight * 0.35);
    });
    await wait(action.clicked ? 2600 : 2100);

    const after = await inspectTabLoadState(page, tabName);
    peakCount = Math.max(peakCount, after.itemCount);
    const beforeOldest = normalizeTime(before.oldestTimeText, before.oldestTimestamp);
    const afterOldest = normalizeTime(after.oldestTimeText, after.oldestTimestamp);
    const movedToOlder =
      !!beforeOldest &&
      !!afterOldest &&
      afterOldest.timestamp < (beforeOldest.timestamp - 60 * 1000);

    if (after.itemCount > before.itemCount || movedToOlder) {
      stagnationRounds = 0;
    } else {
      stagnationRounds += 1;
    }

    if (after.hasNoMoreMarker) {
      reason = 'no_more_marker';
      break;
    }
    if (stopWhenCoveredThreeDays) {
      const oldest = normalizeTime(after.oldestTimeText, after.oldestTimestamp);
      const oldestAge = oldest ? (Date.now() - oldest.timestamp) : -1;
      if (oldest && oldestAge > THREE_DAYS_MS) {
        reason = 'covered_3days';
        break;
      }
    }
    const reachedMinSteps = steps >= minStepsBeforeStableStop;
    if (reachedMinSteps && stagnationRounds >= stagnationLimit && !after.hasLoadMore && !after.hasNextPage) {
      reason = 'stable_no_growth';
      break;
    }
  }

  return { reason, steps, peakCount };
}

// 点击首页的 tab 并抓取内容
async function clickTabAndScrape(page, tabName, options = {}) {
  const {
    requireRecent = false,
    maxLoadSteps = 30,
    saveDebugHtmlPath = ''
  } = options;
  console.log(`\n📋 抓取"${tabName}"...`);
  const posts = [];
  const meta = {
    tabName,
    status: 'failed',
    rawCount: 0,
    keptCount: 0,
    filteredCount: 0,
    loadReason: '',
    loadSteps: 0,
    loadPeakCount: 0,
    timelineFilterAction: '',
    followFilterAction: '',
    endHasLoadMore: false,
    endHasNextPage: false,
    endHasNoMoreMarker: false,
    endItemCount: 0,
    endOldestTimeText: '',
    error: ''
  };

  try {
    // 点击对应的 tab
    const clicked = await page.evaluate((name) => {
      const tabs = document.querySelectorAll('.home-timeline-tabs a');
      for (const tab of tabs) {
        if (tab.textContent.trim() === name) {
          tab.click();
          return true;
        }
      }
      return false;
    }, tabName);

    if (!clicked) {
      console.log(`  未找到"${tabName}" tab`);
      meta.error = 'tab_not_found';
      return { posts, meta };
    }

    console.log(`  已点击"${tabName}" tab，等待加载...`);
    await wait(3000);
    if (tabName === '关注' || tabName === '热门' || tabName === '7x24') {
      const filterResult = await ensureTimelineAllFilter(page);
      meta.timelineFilterAction = filterResult.reason || '';
      meta.followFilterAction = filterResult.reason || '';
      console.log(`  ${tabName}筛选: ${filterResult.reason || 'unknown'}${filterResult.found === false ? ' (未定位到时间线“全部”)' : ''}`);
      await wait(filterResult.clicked ? 2200 : 1000);
    }
    // Warm-up scroll first to trigger the initial batch in lazy feeds.
    await scrollMore(page, tabName === '7x24' ? 3 : 10);
    const forcedMaxLoadSteps =
      tabName === '7x24'
        ? Math.max(maxLoadSteps, 120)
        : tabName === '热门'
          ? Math.max(maxLoadSteps, 60)
          : maxLoadSteps;
    if (forcedMaxLoadSteps !== maxLoadSteps) {
      console.log(`  ${tabName}强制抓取步数: ${forcedMaxLoadSteps} (输入=${maxLoadSteps})`);
    }
    const loadInfo = await smartLoadTab(page, tabName, {
      maxSteps: forcedMaxLoadSteps,
      stopWhenCoveredThreeDays: requireRecent,
      minStepsBeforeStableStop: tabName === '关注' ? 20 : (tabName === '热门' ? 12 : 8)
    });
    meta.loadReason = loadInfo.reason;
    meta.loadSteps = loadInfo.steps;
    meta.loadPeakCount = loadInfo.peakCount;
    console.log(`  智能加载: ${loadInfo.reason} (steps=${loadInfo.steps}, peak=${loadInfo.peakCount})`);
    if (saveDebugHtmlPath) {
      fs.writeFileSync(saveDebugHtmlPath, await page.content());
      console.log(`  已保存 ${saveDebugHtmlPath}`);
    }

    // 提取 article 内容
    const items = await page.evaluate((name) => {
      const results = [];
      if (name === '7x24') {
        const normalizeText = (value) => (value || '').replace(/\s+/g, ' ').trim();
        const now = new Date();
        const dayMs = 24 * 60 * 60 * 1000;
        const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const parseDayOffset = (label) => {
          const text = normalizeText(label);
          if (!text) return null;
          if (/^今天$/.test(text)) return 0;
          if (/^(昨天|昨日)$/.test(text)) return 1;
          if (/^前天$/.test(text)) return 2;
          const md = text.match(/(\d{1,2})月(\d{1,2})日/);
          if (!md) return null;
          const month = parseInt(md[1], 10);
          const day = parseInt(md[2], 10);
          let target = new Date(now.getFullYear(), month - 1, day).getTime();
          if (target > todayStartMs) {
            target = new Date(now.getFullYear() - 1, month - 1, day).getTime();
          }
          const delta = Math.floor((todayStartMs - target) / dayMs);
          return delta >= 0 ? delta : null;
        };

        let dayOffset = 0;
        let lastMinutes = null;
        const liveContainers = document.querySelectorAll('.timeline__live');
        liveContainers.forEach(container => {
          let currentDay = '今天';
          const children = Array.from(container.children || []);
          children.forEach(child => {
            if (child.classList?.contains('home__timeline-live__hd')) {
              const dayText = normalizeText(child.textContent || '');
              if (dayText) {
                currentDay = dayText;
                const offset = parseDayOffset(dayText);
                if (offset !== null) {
                  dayOffset = offset;
                  lastMinutes = null;
                }
              }
              return;
            }
            if (!child.classList?.contains('home__timeline-live__tb')) return;
            const rows = child.querySelectorAll('tr');
            rows.forEach(row => {
              const tds = row.querySelectorAll('td');
              if (tds.length < 3) return;
              const hm = tds[0]?.textContent?.trim() || '';
              const link = tds[2]?.querySelector('a');
              const content = link?.textContent?.replace(/\s+/g, ' ').trim() || '';
              if (!content) return;
              let url = link?.getAttribute?.('href') || link?.href || '';
              if (url.startsWith('//')) {
                url = `https:${url}`;
              } else if (url.startsWith('http://')) {
                url = `https://${url.slice('http://'.length)}`;
              } else if (url.startsWith('/')) {
                url = `https://xueqiu.com${url}`;
              }
              let profileUrl = '';
              const profileMatch = url.match(/xueqiu\.com\/([^/]+)\/\d+/i);
              if (profileMatch) {
                profileUrl = `https://xueqiu.com/${profileMatch[1]}`;
              }
              const time = hm ? `${currentDay} ${hm}` : currentDay;
              let inferredTs = '';
              const hmMatch = hm.match(/^(\d{1,2}):(\d{2})$/);
              if (hmMatch) {
                const hour = parseInt(hmMatch[1], 10);
                const minute = parseInt(hmMatch[2], 10);
                const minutesOfDay = hour * 60 + minute;
                if (lastMinutes !== null && minutesOfDay > lastMinutes + 1) {
                  dayOffset += 1;
                }
                lastMinutes = minutesOfDay;
                inferredTs = String(todayStartMs - dayOffset * dayMs + hour * 60 * 60 * 1000 + minute * 60 * 1000);
              }
              results.push({
                content: content.substring(0, 500),
                time,
                timestamp: inferredTs,
                url,
                user: '7X24快讯',
                profileUrl
              });
            });
          });
        });
        return results;
      }

      const primarySelector = '.home-timeline .timeline__item, .home-timeline .status-item';
      const fallbackSelector = '.timeline__item, .status-item, .container__item, [data-testid="status"], article, .item';
      const primaryNodes = document.querySelectorAll(primarySelector);
      const nodes = primaryNodes.length > 0 ? primaryNodes : document.querySelectorAll(fallbackSelector);
      const timePattern = /(\d+\s*(?:小时|小?时|小|分钟|分|天|日)(?:前)?|刚刚|今天\s*\d{0,2}:\d{0,2}|今天|昨日\s*\d{0,2}:\d{0,2}|昨日|昨天\s*\d{0,2}:\d{0,2}|昨天|前天\s*\d{0,2}:\d{0,2}|前天|\d{1,2}-\d{1,2}(?:\s*\d{1,2}:\d{1,2})?|\d{4}-\d{1,2}-\d{1,2})/;

      nodes.forEach(node => {
        const text = node.textContent || '';
        if (text.replace(/\s+/g, '').length < 30) return;

        const userEl = node.querySelector('.user-name, .username, .author, .name, a[href^="/u/"], a[href*="//xueqiu.com/u/"]');
        let user = userEl?.textContent?.trim() || '';
        if (user.includes('·')) {
          user = user.split('·')[0].trim();
        }
        let profileUrl = userEl?.getAttribute?.('href') || '';
        if (profileUrl && profileUrl.startsWith('/')) {
          profileUrl = `https://xueqiu.com${profileUrl}`;
        }

        const timeEl = node.querySelector('time, .time, .subinfo, .status__time, .created_at, .date');
        let timeText = timeEl?.textContent?.trim() || '';
        if (!timeText) {
          const match = text.match(timePattern);
          timeText = match ? match[0] : '';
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

        if (!timeText && !timestamp) return;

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
        for (const sel of linkSelectors) {
          const link = node.querySelector(sel);
          if (!link) continue;
          let href = link.getAttribute('href') || link.href || '';
          if (!href) continue;
          if (href.startsWith('/')) {
            href = `https://xueqiu.com${href}`;
          }
          url = href;
          if (/xueqiu\.com\/\d{4,}\/\d+/i.test(href) || /\/status(?:es)?\//i.test(href)) {
            break;
          }
        }

        const content = text.replace(/\s+/g, ' ').trim().substring(0, 500);
        results.push({
          content,
          time: timeText,
          timestamp,
          url,
          user,
          profileUrl
        });
      });
      return results;
    }, tabName);
    meta.rawCount = items.length;

    console.log(`  提取到 ${items.length} 条原始数据`);

    const collectedAt = new Date().toISOString();
    let filteredCount = 0;
    for (const item of items) {
      const normalized = normalizeTime(item.time, item.timestamp);
      if (requireRecent && (!normalized || !normalized.isRecent)) {
        filteredCount += 1;
        continue;
      }
      posts.push({
        type: tabName,
        user: item.user || '',
        profileUrl: item.profileUrl || '',
        content: item.content,
        time: item.time || '',
        timeISO: normalized?.iso || '',
        timestamp: normalized?.timestamp || null,
        url: item.url || '',
        collectedAt
      });
    }
    meta.keptCount = posts.length;
    meta.filteredCount = filteredCount;
    meta.status = posts.length > 0 ? 'success' : 'failed';
    if (requireRecent) {
      console.log(`  最近3天过滤移除 ${filteredCount} 条`);
    }

    const endState = await inspectTabLoadState(page, tabName);
    meta.endHasLoadMore = endState.hasLoadMore;
    meta.endHasNextPage = endState.hasNextPage;
    meta.endHasNoMoreMarker = endState.hasNoMoreMarker;
    meta.endItemCount = endState.itemCount;
    meta.endOldestTimeText = endState.oldestTimeText || '';
    console.log(
      `  结束检测: hasMore=${endState.hasLoadMore}, hasNext=${endState.hasNextPage}, noMore=${endState.hasNoMoreMarker}, endCount=${endState.itemCount}`
    );

  } catch (e) {
    console.log(`  ${tabName}抓取失败: ${e.message}`);
    meta.error = e.message;
  }

  console.log(`✅ ${tabName}: ${posts.length} 条`);
  return { posts, meta };
}

// 抓取侧边栏热门
async function scrapeSidebarHot(page) {
  console.log('\n🔥 抓取侧边栏热门...');
  const posts = [];

  try {
    const collectedAt = new Date().toISOString();
    const items = await page.evaluate(() => {
      const results = [];
      const stockHotItems = document.querySelectorAll('.stock-hot__list .stock-item');
      stockHotItems.forEach(item => {
        const text = item.textContent?.replace(/\s+/g, ' ').trim() || '';
        if (text.length > 5) {
          results.push({ content: text.substring(0, 100) });
        }
      });
      return results;
    });

    for (const item of items) {
      posts.push({
        type: '热股榜',
        user: '',
        content: item.content,
        time: '',
        timeISO: '',
        timestamp: null,
        url: '',
        profileUrl: '',
        collectedAt
      });
    }
  } catch (e) {
    console.log(`侧边栏热门失败: ${e.message}`);
  }

  console.log(`✅ 热股榜: ${posts.length} 条`);
  return posts;
}

function deduplicatePosts(posts) {
  const seen = new Set();
  return posts.filter(post => {
    const base = post.content ? post.content.slice(0, 80) : '';
    const key = post.url || `${post.type}:${base}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// 保存数据
function saveData(allPosts) {
  const dateStr = getDateString();

  const jsonFile = path.join(OUTPUT_DIR, `xueqiu_${dateStr}.json`);
  const summary = {};
  allPosts.forEach(p => {
    summary[p.type] = (summary[p.type] || 0) + 1;
  });

  fs.writeFileSync(jsonFile, JSON.stringify({
    crawlTime: new Date().toLocaleString('zh-CN'),
    total: allPosts.length,
    summary,
    posts: allPosts
  }, null, 2));
  console.log(`\n💾 JSON: ${jsonFile}`);

  const txtFile = path.join(OUTPUT_DIR, `xueqiu_${dateStr}.txt`);
  let txt = `雪球数据采集 - ${new Date().toLocaleString('zh-CN')}\n总计: ${allPosts.length} 条\n${'='.repeat(50)}\n`;

  const grouped = {};
  allPosts.forEach(p => {
    if (!grouped[p.type]) grouped[p.type] = [];
    grouped[p.type].push(p);
  });

  for (const [type, posts] of Object.entries(grouped)) {
    txt += `\n\n【${type}】${posts.length} 条\n${'-'.repeat(30)}\n`;
    posts.forEach((p, i) => {
      let isoDisplay = '';
      if (p.timeISO) {
        const parsed = new Date(p.timeISO);
        if (!Number.isNaN(parsed.getTime())) {
          isoDisplay = parsed.toLocaleString('zh-CN');
        }
      }
      const timeDisplay = p.time || isoDisplay;
      txt += `\n[${i + 1}] ${p.user || ''} ${timeDisplay}\n${p.content}\n`;
      if (p.url) {
        txt += `${p.url}\n`;
      }
    });
  }

  fs.writeFileSync(txtFile, txt);
  console.log(`📄 TXT: ${txtFile}`);
}

// 主函数
async function main() {
  const cliArgs = parseCliArgs(process.argv.slice(2));
  const previousState = loadRunState();
  const tabsToRun = resolveTabsToRun(cliArgs, previousState);

  console.log('🚀 雪球数据采集器启动...');
  console.log(`📁 用户数据目录: ${USER_DATA_DIR}`);
  console.log(`📅 采集范围: 最近3天`);
  if (cliArgs.onlyTabs) {
    console.log(`🎯 指定 tabs: ${cliArgs.onlyTabs.join(', ')}`);
  } else if (cliArgs.focusFailed) {
    console.log('🎯 仅重测上次未成功的部分');
  }
  console.log(`🧠 智能加载上限: ${cliArgs.maxLoadSteps} steps/tab`);
  if (tabsToRun.length === 0) {
    console.log('✅ 没有需要执行的 tab（上次都成功，且你开启了 focus-failed）');
    return;
  }
  console.log(`📋 本次执行: ${tabsToRun.join(', ')}`);

  const browser = await chromium.launchPersistentContext(USER_DATA_DIR, withChromiumPersistentOptions({
    headless: false,
    viewport: { width: 1400, height: 900 },
    args: ['--disable-blink-features=AutomationControlled']
  }));

  const page = browser.pages()[0] || await browser.newPage();
  const allPosts = [];
  const runState = {
    runAt: new Date().toISOString(),
    args: process.argv.slice(2),
    tabs: {}
  };

  try {
    console.log('\n🌐 访问雪球首页...');
    if (!await safeGoto(page, 'https://xueqiu.com/')) {
      console.log('首页访问失败');
      for (const tab of tabsToRun) {
        runState.tabs[tab] = { status: 'failed', reason: 'goto_home_failed' };
      }
      return;
    }
    await wait(3000);

    if (tabsToRun.includes('热股榜')) {
      const hotPosts = await scrapeSidebarHot(page);
      allPosts.push(...hotPosts);
      runState.tabs['热股榜'] = {
        status: hotPosts.length > 0 ? 'success' : 'failed',
        keptCount: hotPosts.length
      };
    } else {
      runState.tabs['热股榜'] = { status: 'skipped' };
      console.log('⏭️ 跳过 "热股榜"');
    }

    if (tabsToRun.includes('关注')) {
      const following = await clickTabAndScrape(page, '关注', {
        requireRecent: true,
        maxLoadSteps: cliArgs.maxLoadSteps
      });
      allPosts.push(...following.posts);
      runState.tabs['关注'] = following.meta;
    } else {
      runState.tabs['关注'] = { status: 'skipped' };
      console.log('⏭️ 跳过 "关注"');
    }

    if (tabsToRun.includes('热门')) {
      const hot = await clickTabAndScrape(page, '热门', {
        requireRecent: true,
        maxLoadSteps: cliArgs.maxLoadSteps
      });
      allPosts.push(...hot.posts);
      runState.tabs['热门'] = hot.meta;
    } else {
      runState.tabs['热门'] = { status: 'skipped' };
      console.log('⏭️ 跳过 "热门"');
    }

    if (tabsToRun.includes('7x24')) {
      const live = await clickTabAndScrape(page, '7x24', {
        requireRecent: true,
        maxLoadSteps: cliArgs.maxLoadSteps,
        saveDebugHtmlPath: './debug-7x24.html'
      });
      allPosts.push(...live.posts);
      runState.tabs['7x24'] = live.meta;
    } else {
      runState.tabs['7x24'] = { status: 'skipped' };
      console.log('⏭️ 跳过 "7x24"');
    }

    const uniquePosts = deduplicatePosts(allPosts);

    if (uniquePosts.length > 0) {
      saveData(uniquePosts);
      console.log(`\n🎉 完成！共 ${uniquePosts.length} 条（去重后）`);
    } else {
      console.log('\n⚠️ 未抓取到数据');
    }

  } catch (e) {
    console.error('❌ 出错:', e.message);
  } finally {
    runState.finishedAt = new Date().toISOString();
    saveRunState(runState);
    console.log(`🧾 运行状态已保存: ${RUN_STATE_FILE}`);
    console.log('\n5秒后关闭...');
    await wait(5000);
    await browser.close();
  }
}

main().catch(console.error);
