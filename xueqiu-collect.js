/**
 * 雪球采集 - 模拟正常浏览版
 *
 * 模拟用户在首页刷帖子的行为：
 * 1. 刷新关注页的帖子
 * 2. 刷新热门页的帖子
 * 3. 随机滚动、随机停留
 *
 * 使用：
 * 1. ./start-chrome-debug.sh  启动调试Chrome
 * 2. 在Chrome中登录雪球
 * 3. node xueqiu-collect.js   运行采集
 */

import { chromium } from "playwright";
import { writeFileSync, existsSync, mkdirSync, readFileSync } from "fs";

const CDP_URL = "http://127.0.0.1:9222";
const OUTPUT_DIR = "output";
const DATA_FILE = `${OUTPUT_DIR}/posts.json`;

if (!existsSync(OUTPUT_DIR)) mkdirSync(OUTPUT_DIR, { recursive: true });

// 加载已保存的数据
function loadExistingPosts() {
  if (existsSync(DATA_FILE)) {
    try {
      const data = JSON.parse(readFileSync(DATA_FILE, "utf8"));
      console.log(`📂 加载已有数据: ${data.length} 条帖子`);
      return data;
    } catch (e) {}
  }
  return [];
}

// 保存数据
function savePosts(posts) {
  writeFileSync(DATA_FILE, JSON.stringify(posts, null, 2));
}

// 随机延迟（模拟人类行为）
function randomDelay(min = 500, max = 2000) {
  const ms = Math.floor(Math.random() * (max - min)) + min;
  return new Promise((r) => setTimeout(r, ms));
}

// 随机滚动
async function humanScroll(page) {
  const scrolls = Math.floor(Math.random() * 3) + 2; // 2-4次滚动
  for (let i = 0; i < scrolls; i++) {
    const distance = Math.floor(Math.random() * 500) + 300; // 300-800px
    await page.evaluate((d) => {
      window.scrollBy({ top: d, behavior: "smooth" });
    }, distance);
    await randomDelay(800, 1500);
  }
}

// 从当前页面提取帖子
async function extractPosts(page, source) {
  return await page.evaluate((src) => {
    const posts = [];
    const seen = new Set();

    // 查找帖子容器 - 雪球的帖子结构
    const selectors = [
      ".timeline__item",
      ".status-item",
      ".container .item",
      "[data-testid='status']",
      ". statuses .status",
    ];

    document.querySelectorAll(".timeline__item, .status-item, .container__item, article, .item").forEach((item) => {
      try {
        // 查找帖子链接
        const link = item.querySelector("a[href*='/']");
        if (!link) return;

        let url = link.getAttribute("href");
        if (!url || url === "/" || url === "#") return;
        if (url.startsWith("/")) url = `https://xueqiu.com${url}`;

        // 过滤非帖子链接
        if (url.includes("/friends") || url.includes("/statuses") || url.includes("/search")) return;
        if (seen.has(url)) return;
        seen.add(url);

        // 提取作者
        const authorEl = item.querySelector(".user-name, .username, .author, a[href^='/']");
        const author = authorEl?.textContent?.trim() || "";

        // 提取内容
        const contentEl = item.querySelector(".status-content, .content, .timeline__content, article, p");
        let content = contentEl?.textContent?.trim() || "";
        content = content.slice(0, 300);

        // 提取时间
        const timeEl = item.querySelector(".time, .date, .subinfo, .created_at");
        const time = timeEl?.textContent?.trim() || "";

        // 提取互动数据
        const likeEl = item.querySelector("[class*='like'], [class*='retweet'], .action");
        const likes = likeEl?.textContent?.trim() || "";

        // 提取用户ID
        const userLink = item.querySelector("a[href^='/']");
        let userId = "";
        if (userLink) {
          const href = userLink.getAttribute("href");
          const match = href.match(/^\/(\d+)/);
          if (match) userId = match[1];
        }

        posts.push({
          url,
          userId,
          author,
          content,
          time,
          likes,
          source: src,
          collectedAt: new Date().toISOString(),
        });
      } catch (e) {}
    });

    return posts;
  }, source);
}

// 浏览关注页
async function browseFollowing(page, allPosts) {
  console.log("\n📱 浏览关注页...\n");

  await page.goto("https://xueqiu.com", { waitUntil: "domcontentloaded", timeout: 15000 });
  await randomDelay(1000, 2000);

  // 点击"关注"tab
  try {
    const followingTab = await page.locator("text=关注").first();
    if (await followingTab.isVisible()) {
      await followingTab.click();
      await randomDelay(1500, 2500);
    }
  } catch (e) {}

  // 模拟刷帖子
  const rounds = Math.floor(Math.random() * 3) + 3; // 3-5轮
  console.log(`   刷 ${rounds} 轮帖子`);

  for (let i = 0; i < rounds; i++) {
    console.log(`   第 ${i + 1}/${rounds} 轮...`);

    // 提取帖子
    const posts = await extractPosts(page, "关注");
    const newCount = mergePosts(allPosts, posts);
    console.log(`      发现 ${posts.length} 条，新增 ${newCount} 条`);

    // 随机点击一个帖子看看
    if (Math.random() > 0.7 && posts.length > 0) {
      const randomPost = posts[Math.floor(Math.random() * posts.length)];
      try {
        console.log(`      查看帖子: ${randomPost.author}`);
        await page.goto(randomPost.url, { waitUntil: "domcontentloaded", timeout: 10000 });
        await randomDelay(1500, 2500);
        await humanScroll(page);
        await page.goBack({ waitUntil: "domcontentloaded", timeout: 10000 });
        await randomDelay(500, 1000);
      } catch (e) {
        console.log(`      跳转失败，继续`);
      }
    }

    // 滚动加载更多
    await humanScroll(page);

    // 随机暂停（模拟阅读）
    if (Math.random() > 0.6) {
      console.log("      阅读中...");
      await randomDelay(2000, 5000);
    }

    savePosts(allPosts);
  }
}

// 浏览热门页
async function browseHot(page, allPosts) {
  console.log("\n🔥 浏览热门页...\n");

  await page.goto("https://xueqiu.com/hots", { waitUntil: "domcontentloaded", timeout: 15000 });
  await randomDelay(1000, 2000);

  // 模拟刷帖子
  const rounds = Math.floor(Math.random() * 3) + 3;
  console.log(`   刷 ${rounds} 轮帖子`);

  for (let i = 0; i < rounds; i++) {
    console.log(`   第 ${i + 1}/${rounds} 轮...`);

    const posts = await extractPosts(page, "热门");
    const newCount = mergePosts(allPosts, posts);
    console.log(`      发现 ${posts.length} 条，新增 ${newCount} 条`);

    // 随机点击查看
    if (Math.random() > 0.6 && posts.length > 0) {
      const randomPost = posts[Math.floor(Math.random() * posts.length)];
      try {
        console.log(`      查看帖子: ${randomPost.author}`);
        await page.goto(randomPost.url, { waitUntil: "domcontentloaded", timeout: 10000 });
        await randomDelay(1500, 2500);
        await humanScroll(page);
        await page.goBack({ waitUntil: "domcontentloaded", timeout: 10000 });
        await randomDelay(500, 1000);
      } catch (e) {
        console.log(`      跳转失败，继续`);
      }
    }

    await humanScroll(page);

    if (Math.random() > 0.6) {
      console.log("      阅读中...");
      await randomDelay(2000, 5000);
    }

    savePosts(allPosts);
  }
}

// 合并帖子（去重）
function mergePosts(allPosts, newPosts) {
  const existingUrls = new Set(allPosts.map((p) => p.url));
  let added = 0;
  for (const post of newPosts) {
    if (!existingUrls.has(post.url)) {
      allPosts.push(post);
      existingUrls.add(post.url);
      added++;
    }
  }
  return added;
}

// 主函数
async function main() {
  console.log("🚀 雪球采集器 - 模拟浏览版\n");
  console.log("   连接: " + CDP_URL + "\n");

  let browser;
  try {
    browser = await chromium.connectOverCDP(CDP_URL);
    console.log("✅ 已连接到 Chrome\n");

    const context = browser.contexts()[0];
    const page = context.pages().find((p) => !p.url().startsWith("devtools://")) || context.pages()[0];

    console.log("📱 当前页面:", page.url());

    // 加载已有数据
    const allPosts = loadExistingPosts();

    // 循环采集
    const cycles = 3; // 采集3轮
    for (let cycle = 1; cycle <= cycles; cycle++) {
      console.log(`\n${"=".repeat(40)}`);
      console.log(`🔄 第 ${cycle}/${cycles} 轮采集`);
      console.log(`${"=".repeat(40)}`);

      // 浏览关注页
      await browseFollowing(page, allPosts);
      savePosts(allPosts);
      console.log(`   📊 累计 ${allPosts.length} 条帖子`);

      // 休息一下
      console.log("\n   休息一会儿...");
      await randomDelay(2000, 4000);

      // 浏览热门页
      await browseHot(page, allPosts);
      savePosts(allPosts);
      console.log(`   📊 累计 ${allPosts.length} 条帖子`);

      if (cycle < cycles) {
        console.log("\n   轮次间隔...");
        await randomDelay(3000, 6000);
      }
    }

    console.log(`\n${"=".repeat(40)}`);
    console.log(`✅ 采集完成！`);
    console.log(`   总帖子: ${allPosts.length} 条`);
    console.log(`   保存位置: ${DATA_FILE}`);
    console.log(`${"=".repeat(40)}`);

  } catch (err) {
    console.error("❌ 错误:", err.message);
    console.log("\n💡 请确保:");
    console.log("   1. 已运行 ./start-chrome-debug.sh 启动调试Chrome");
    console.log("   2. 已在Chrome中登录雪球");
  }
}

main().catch(console.error);
