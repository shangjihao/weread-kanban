import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const htmlPath = path.resolve(process.cwd(), "index.html");
const htmlSource = fs.readFileSync(htmlPath, "utf8");

function loadCoreFromHtml() {
  const match = htmlSource.match(
    /<script id="weread-core-script">([\s\S]*?)<\/script>/
  );
  assert.ok(match, "index.html must contain #weread-core-script");
  const fakeWindow = {};
  const fn = new Function("window", match[1]);
  fn(fakeWindow);
  assert.ok(fakeWindow.WeReadKanbanCore, "WeReadKanbanCore must be exposed");
  return fakeWindow.WeReadKanbanCore;
}

const Core = loadCoreFromHtml();

test("formatDuration handles edge cases accurately in seconds", () => {
  assert.equal(Core.formatDuration(0), "0分钟");
  assert.equal(Core.formatDuration(30), "不足1分钟");
  assert.equal(Core.formatDuration(60), "1分钟");
  assert.equal(Core.formatDuration(3600), "1小时");
  assert.equal(Core.formatDuration(5460), "1小时31分钟");
  assert.equal(Core.formatDuration(-50), "0分钟");
});

test("incremental sync plans cross-year boundary and missing historical years accurately", () => {
  const ts = (y, m) => Math.floor(Date.UTC(y, m - 1, 15, 4, 0, 0) / 1000);
  const overall = {
    readTimes: {
      [String(ts(2024, 1))]: 100000,
      [String(ts(2025, 1))]: 200000,
      [String(ts(2026, 1))]: 50000,
    },
  };
  const existingYears = {
    // 2024 intentionally missing to verify backfill
    "2025": {
      annual: { totalReadTime: 180000 },
      months: {
        "1": { totalReadTime: 10000 },
        "10": { totalReadTime: 15000 },
        "11": { totalReadTime: 12000 },
      },
    },
  };
  const lastSyncedAt = "2025-11-20T08:00:00.000Z";
  const nowDate = new Date("2026-02-10T08:00:00.000Z");

  const yearPlan = Core.planYearSyncTargets(
    overall,
    existingYears,
    lastSyncedAt,
    "incremental",
    nowDate
  );

  assert.equal(yearPlan.effectiveMode, "incremental");
  assert.deepEqual(yearPlan.yearsToFetch, [2024, 2025, 2026]);
  assert.deepEqual(yearPlan.lastSyncYM, { year: 2025, month: 11 });

  // For 2025: months 1 and 10 are cached and before 2025-11 -> skip!
  // Months 11 (at boundary) and 12 (after boundary) -> must fetch!
  const annual2025 = {
    readTimes: {
      [String(ts(2025, 1))]: 10000,
      [String(ts(2025, 10))]: 15000,
      [String(ts(2025, 11))]: 18000,
      [String(ts(2025, 12))]: 22000,
    },
  };
  const months2025 = Core.planMonthSyncTargets(
    2025,
    annual2025,
    existingYears["2025"],
    yearPlan.effectiveMode,
    yearPlan.lastSyncYM,
    nowDate
  );
  assert.deepEqual(months2025, [11, 12]);

  // For 2026: months 1 and 2 (current month) -> must fetch!
  const annual2026 = {
    readTimes: {
      [String(ts(2026, 1))]: 25000,
    },
  };
  const months2026 = Core.planMonthSyncTargets(
    2026,
    annual2026,
    null,
    yearPlan.effectiveMode,
    yearPlan.lastSyncYM,
    nowDate
  );
  assert.deepEqual(months2026, [1, 2]);
});

test("computeYearView ignores ebooks and albums and merges multi-month manual entries", () => {
  const state = Core.createDemoState();
  const baseline = Core.computeYearView(state, 2026, new Date("2026-12-17T02:00:00Z"));
  const baseAnnualTotal = baseline.summary.totalSeconds;
  const baseJanTotal = baseline.months[0].totalSeconds;

  // Ignore ebook demo-1 and audio album demo-a1
  state.ignoredBooks["book:demo-1"] = { key: "book:demo-1", title: "三体全集", author: "刘慈欣" };
  state.ignoredBooks["album:demo-a1"] = { key: "album:demo-a1", title: "明朝那些事儿（有声版）", author: "当年明月" };

  // Add two manual entries for the same book in Jan and Feb
  state.manualEntries.push(
    { id: "m1", year: 2026, month: 1, title: "纸质书测试", author: "张三", durationSeconds: 3600, finished: false },
    { id: "m2", year: 2026, month: 2, title: "纸质书测试", author: "张三", durationSeconds: 7200, finished: true }
  );

  const adjusted = Core.computeYearView(state, 2026, new Date("2026-12-17T02:00:00Z"));

  // Neither ignored book should appear in annual or Jan rankings
  assert.equal(adjusted.annualRanking.some((b) => b.key === "book:demo-1"), false);
  assert.equal(adjusted.annualRanking.some((b) => b.key === "album:demo-a1"), false);
  assert.equal(adjusted.monthRankings["1"].some((b) => b.key === "book:demo-1"), false);
  assert.equal(adjusted.monthRankings["1"].some((b) => b.key === "album:demo-a1"), false);

  // Annual total = base - 128400 (demo-1) - 53400 (demo-a1) + 10800 (manual)
  assert.equal(adjusted.summary.totalSeconds, baseAnnualTotal - 128400 - 53400 + 10800);
  assert.equal(adjusted.adjustments.ignoredInAnnualCount, 2);
  assert.equal(adjusted.adjustments.manualEntryCount, 2);

  // Manual book merged in annual ranking (3600 + 7200 = 10800) with both entryIds
  const annualManual = adjusted.annualRanking.find((b) => b.title === "纸质书测试");
  assert.ok(annualManual);
  assert.equal(annualManual.readTime, 10800);
  assert.deepEqual(annualManual.entryIds, ["m1", "m2"]);

  // Monthly ranking keeps per-month duration
  const janManual = adjusted.monthRankings["1"].find((b) => b.title === "纸质书测试");
  assert.equal(janManual.readTime, 3600);
  assert.ok(adjusted.months[0].totalSeconds < baseJanTotal);
});

test("buildExportHtml physically excludes ignored books, other years, secrets, and escapes </script>", () => {
  const state = Core.createDemoState();
  state.ignoredBooks["book:demo-1"] = { key: "book:demo-1", title: "三体全集", author: "刘慈欣" };
  state.manualEntries.push({
    id: "m_xss",
    year: 2026,
    month: 5,
    title: "测试书</script><script>alert(1)</script>",
    author: "A&B",
    durationSeconds: 3600,
    finished: true,
  });

  const snapshot = Core.buildExportSnapshot(state, 2026, new Date("2026-12-17T02:00:00Z"));
  const exportedHtml = Core.buildExportHtml(htmlSource, snapshot);

  // Ignored book title must not appear in the embedded snapshot
  const snapMatch = exportedHtml.match(
    /<script id="weread-snapshot" type="application\/json">([\s\S]*?)<\/script>/
  );
  assert.ok(snapMatch, "Exported HTML must contain embedded snapshot");
  const rawSnapStr = snapMatch[1];

  assert.equal(rawSnapStr.includes("三体全集"), false, "Ignored book must be physically excluded");
  assert.equal(rawSnapStr.includes("2025"), false, "Other years must not be included");
  assert.equal(rawSnapStr.includes("wrk-"), false, "No API key may appear in snapshot");
  assert.equal(rawSnapStr.includes("</script>"), false, "Unescaped </script> must not appear");

  const parsedSnap = JSON.parse(rawSnapStr);
  assert.equal(parsedSnap.readonly, true);
  assert.equal(parsedSnap.year, 2026);
  const manualBook = parsedSnap.view.monthRankings["5"].find((b) => b.isManual);
  assert.equal(manualBook.title, "测试书</script><script>alert(1)</script>");
});

test("deepLink converts weread book-detail to web/reader and rejects unsafe schemes", () => {
  const state = Core.createDemoState();
  state.raw.bookLinks = {
    "demo-1": "https://weread.qq.com/book-detail?type=1&v=47a32050813ab98e3g013257",
    "demo-2": "javascript:alert(1)",
  };
  state.raw.shelfHints.push({
    bookId: "demo-3",
    title: "人类简史",
    author: "尤瓦尔·赫拉利",
    deepLink: "https://weread.qq.com/web/reader/alreadyweb123",
  });
  state.manualEntries.push({
    id: "m_link",
    year: 2026,
    month: 4,
    title: "外链补录书",
    author: "作者",
    deepLink: "https://book.douban.com/subject/12345/",
    durationSeconds: 3600,
    finished: false,
  });

  const view = Core.computeYearView(state, 2026, new Date("2026-12-17T02:00:00Z"));
  const b1 = view.annualRanking.find((b) => b.id === "demo-1");
  const b2 = view.annualRanking.find((b) => b.id === "demo-2");
  const b3 = view.annualRanking.find((b) => b.id === "demo-3");
  const bm = view.monthRankings["4"].find((b) => b.title === "外链补录书");

  assert.equal(b1.deepLink, "https://weread.qq.com/web/reader/47a32050813ab98e3g013257");
  assert.equal(b2.deepLink, "");
  assert.equal(b3.deepLink, "https://weread.qq.com/web/reader/alreadyweb123");
  assert.equal(bm.deepLink, "https://book.douban.com/subject/12345/");

  const snap = Core.buildExportSnapshot(state, 2026, new Date("2026-12-17T02:00:00Z"));
  assert.equal(
    snap.view.annualRanking.find((b) => b.id === "demo-1").deepLink,
    "https://weread.qq.com/web/reader/47a32050813ab98e3g013257"
  );
});

test("computeYearlySeries returns chronological years with ignore and manual adjustments", () => {
  const state = Core.createDemoState();
  state.ignoredBooks["book:demo-1"] = { key: "book:demo-1", title: "三体全集", author: "刘慈欣" };
  state.manualEntries.push({
    id: "m_2025",
    year: 2025,
    month: 6,
    title: "2025补录书",
    author: "作者",
    durationSeconds: 7200,
    finished: true,
  });

  const series = Core.computeYearlySeries(state, new Date("2026-12-17T02:00:00Z"));
  assert.deepEqual(
    series.years.map((y) => y.year),
    [2025, 2026]
  );
  // 2025 base 312000 + 7200 manual = 319200
  assert.equal(series.years[0].totalSeconds, 319200);
  // 2026 has demo-1 (128400) deducted
  assert.equal(series.totalSeconds, series.years[0].totalSeconds + series.years[1].totalSeconds);
});

test("month-scoped ignore only ignores the target month and adjusts annual totals without affecting other months", () => {
  const state = Core.createDemoState();
  const baseline = Core.computeYearView(state, 2026, new Date("2026-12-17T02:00:00Z"));

  // demo-1 appears in month 1 and month 3 (even idx: 0, 2, 4...)
  const janBook1 = baseline.monthRankings["1"].find((b) => b.key === "book:demo-1");
  const marBook1 = baseline.monthRankings["3"].find((b) => b.key === "book:demo-1");
  const annualBook1 = baseline.annualRanking.find((b) => b.key === "book:demo-1");
  assert.ok(janBook1 && marBook1 && annualBook1);

  // Ignore book:demo-1 ONLY in 2026-1
  const mKey = Core.makeMonthIgnoreKey(2026, 1, "book:demo-1");
  state.ignoredBooks[mKey] = {
    key: mKey,
    scope: "month",
    year: 2026,
    month: 1,
    bookKey: "book:demo-1",
    title: "三体全集",
  };

  const adjusted = Core.computeYearView(state, 2026, new Date("2026-12-17T02:00:00Z"));

  // Month 1: book:demo-1 removed and duration deducted
  assert.equal(adjusted.monthRankings["1"].some((b) => b.key === "book:demo-1"), false);
  assert.equal(adjusted.months[0].totalSeconds, baseline.months[0].totalSeconds - janBook1.readTime);

  // Month 3: book:demo-1 STILL present and untouched!
  const marBook1After = adjusted.monthRankings["3"].find((b) => b.key === "book:demo-1");
  assert.ok(marBook1After);
  assert.equal(marBook1After.readTime, marBook1.readTime);
  assert.equal(adjusted.months[2].totalSeconds, baseline.months[2].totalSeconds);

  // Annual: total deducted by Jan's readTime, and book:demo-1 stays in annual ranking with reduced readTime
  assert.equal(adjusted.summary.totalSeconds, baseline.summary.totalSeconds - janBook1.readTime);
  const annualBook1After = adjusted.annualRanking.find((b) => b.key === "book:demo-1");
  assert.ok(annualBook1After);
  assert.equal(annualBook1After.readTime, annualBook1.readTime - janBook1.readTime);
});

test("computeYearView aggregates monthly rankings capped at top 10 when annual.readLongest is absent (e.g. 2023)", () => {
  const books = Array.from({ length: 12 }, (_, i) => ({
    bookId: `b2023-${i + 1}`,
    title: `测试书${i + 1}`,
    author: "作者",
  }));
  const state = {
    version: 1,
    raw: {
      years: {
        "2023": {
          annual: {
            totalReadTime: 200000,
            readDays: 200,
          },
          months: {
            "1": {
              totalReadTime: 80000,
              readLongest: books.slice(0, 8).map((b, i) => ({ book: b, readTime: (12 - i) * 1000 })),
            },
            "2": {
              totalReadTime: 60000,
              readLongest: [
                { book: books[0], readTime: 10000 },
                ...books.slice(8, 12).map((b, i) => ({ book: b, readTime: (4 - i) * 1000 })),
              ],
            },
          },
        },
      },
    },
    ignoredBooks: {},
    manualEntries: [],
  };

  const view = Core.computeYearView(state, 2023, new Date("2026-12-17T02:00:00Z"));
  assert.equal(view.annualRankingFromMonths, true);
  assert.equal(view.annualRanking.length, 10);
  assert.equal(view.annualRanking[0].id, "b2023-1");
  assert.equal(view.annualRanking[0].readTime, 22000);
});

test("theme helpers normalize unknown values and cycle system -> light -> dark -> system", () => {
  assert.equal(Core.THEME_STORAGE_KEY, "weread_kanban_theme");
  assert.equal(Core.normalizeThemeMode("system"), "system");
  assert.equal(Core.normalizeThemeMode("light"), "light");
  assert.equal(Core.normalizeThemeMode("dark"), "dark");
  assert.equal(Core.normalizeThemeMode(""), "system");
  assert.equal(Core.normalizeThemeMode(null), "system");
  assert.equal(Core.normalizeThemeMode(undefined), "system");
  assert.equal(Core.normalizeThemeMode("midnight"), "system");

  assert.equal(Core.nextThemeMode("system"), "light");
  assert.equal(Core.nextThemeMode("light"), "dark");
  assert.equal(Core.nextThemeMode("dark"), "system");
  assert.equal(Core.nextThemeMode("invalid"), "light");
});

test("buildExportHtml strips fixed data-theme attribute from root html tag", () => {
  const state = Core.createDemoState();
  const snapshot = Core.buildExportSnapshot(state, 2026, new Date("2026-12-17T02:00:00Z"));
  const darkSource = htmlSource.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-theme="dark">');
  const lightSource = htmlSource.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-theme="light">');

  const exportedFromDark = Core.buildExportHtml(darkSource, snapshot);
  const exportedFromLight = Core.buildExportHtml(lightSource, snapshot);

  const darkRootTag = exportedFromDark.match(/<html\b[^>]*>/i)?.[0] || "";
  const lightRootTag = exportedFromLight.match(/<html\b[^>]*>/i)?.[0] || "";
  assert.equal(darkRootTag.includes("data-theme"), false);
  assert.equal(lightRootTag.includes("data-theme"), false);
});
