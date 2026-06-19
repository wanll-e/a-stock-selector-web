const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8848);
const PUBLIC_DIR = fs.existsSync(path.join(__dirname, "public"))
  ? path.join(__dirname, "public")
  : __dirname;
const LOG_FILE = path.join(__dirname, "server-runtime.log");

function logLine(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    fs.appendFileSync(LOG_FILE, line, "utf8");
  } catch {
    // Ignore logging failures.
  }
}

process.on("uncaughtException", (error) => {
  logLine(`uncaughtException: ${error && error.stack ? error.stack : error}`);
});

process.on("unhandledRejection", (error) => {
  logLine(`unhandledRejection: ${error && error.stack ? error.stack : error}`);
});

const FIELDS = [
  "f12", "f14", "f2", "f3", "f5", "f6", "f8", "f10", "f15", "f16",
  "f17", "f18", "f20", "f21", "f23", "f24", "f25", "f62", "f100",
].join(",");

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(text);
}

function file(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
    };
    res.writeHead(200, {
      "Content-Type": types[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(data);
  });
}

async function fetchText(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "user-agent": "Mozilla/5.0 AStockSelectorWeb/1.0",
        "accept": "application/json,text/plain,*/*",
        "referer": "https://quote.eastmoney.com/",
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithFallback(urls) {
  let lastError;
  for (const url of urls) {
    try {
      const text = await fetchText(url);
      return JSON.parse(text);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("行情接口无响应");
}

function marketId(code) {
  return String(code || "").startsWith("6") ? "1" : "0";
}

function isMainBoardOrdinary(q) {
  if (!q || !/^\d{6}$/.test(q.code)) return false;
  const name = String(q.name || "").toUpperCase();
  if (name.includes("ST") || name.includes("退") || name.startsWith("N") || name.startsWith("C")) return false;
  return (
    q.code.startsWith("000") ||
    q.code.startsWith("001") ||
    q.code.startsWith("002") ||
    q.code.startsWith("003") ||
    q.code.startsWith("600") ||
    q.code.startsWith("601") ||
    q.code.startsWith("603") ||
    q.code.startsWith("605")
  );
}

function num(value) {
  if (value === null || value === undefined || value === "-") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function cleanIndustry(value) {
  const text = String(value || "").trim();
  return text && text !== "-" ? text : "未分类";
}

function quoteFromRow(row) {
  return {
    code: String(row.f12 || ""),
    name: String(row.f14 || ""),
    industry: cleanIndustry(row.f100),
    price: num(row.f2),
    changePct: num(row.f3),
    volume: num(row.f5),
    amount: num(row.f6),
    turnover: num(row.f8),
    volumeRatio: num(row.f10),
    high: num(row.f15),
    low: num(row.f16),
    open: num(row.f17),
    prevClose: num(row.f18),
    totalCap: num(row.f20),
    floatCap: num(row.f21),
    pe: num(row.f23),
    change5: num(row.f24),
    changeYear: num(row.f25),
    mainInflow: num(row.f62),
  };
}

async function fetchQuotes(progress = () => {}) {
  const pageSize = 200;
  let page = 1;
  let total = Infinity;
  const quotes = [];

  while ((page - 1) * pageSize < total) {
    const query = new URLSearchParams({
      pn: String(page),
      pz: String(pageSize),
      po: "1",
      np: "1",
      fltt: "2",
      invt: "2",
      fid: "f6",
      fs: "m:0+t:6,m:1+t:2",
      fields: FIELDS,
    });
    const pathPart = `/api/qt/clist/get?${query.toString()}`;
    const data = await fetchJsonWithFallback([
      `http://push2delay.eastmoney.com${pathPart}`,
      `https://push2delay.eastmoney.com${pathPart}`,
      `http://push2.eastmoney.com${pathPart}`,
      `https://push2.eastmoney.com${pathPart}`,
    ]);
    const rows = data && data.data && Array.isArray(data.data.diff) ? data.data.diff : [];
    total = num(data && data.data && data.data.total);
    for (const row of rows) {
      const quote = quoteFromRow(row);
      if (quote.code) quotes.push(quote);
    }
    if (page % 5 === 0) progress(quotes.length, total);
    if (!rows.length) break;
    page += 1;
  }
  if (!quotes.length) throw new Error("行情列表为空，可能是网络、VPN 或行情接口波动");
  return quotes;
}

async function fetchMarketScore() {
  const indexes = ["1.000001", "0.399001", "0.399006"];
  let above = 0;
  let weak = 0;

  await Promise.all(indexes.map(async (secid) => {
    try {
      const query = new URLSearchParams({
        secid,
        fields1: "f1,f2,f3,f4,f5,f6",
        fields2: "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
        klt: "101",
        fqt: "1",
        beg: "0",
        end: "20500101",
        lmt: "35",
      });
      const data = await fetchJsonWithFallback([
        `http://push2his.eastmoney.com/api/qt/stock/kline/get?${query.toString()}`,
        `https://push2his.eastmoney.com/api/qt/stock/kline/get?${query.toString()}`,
      ]);
      const rows = data && data.data && Array.isArray(data.data.klines) ? data.data.klines : [];
      const klines = rows.map(parseKline).filter(Boolean);
      if (klines.length < 12) return;
      const last = klines[klines.length - 1];
      const ma5 = average(klines.slice(-5).map((k) => k.close));
      const ma10 = average(klines.slice(-10).map((k) => k.close));
      if (last.close >= ma5 || last.close >= ma10) above += 1;
      if (last.pct <= -1.5) weak += 1;
    } catch {
      // Market score has a conservative fallback below.
    }
  }));

  let score = above * 3.5;
  if (above >= 2) score += 2.5;
  score += weak === 0 ? 2 : weak === 1 ? 0.8 : 0;
  if (score < 8 && above === 0) score = 6;
  return {
    score: Math.max(0, Math.min(15, score)),
    aboveIndexCount: above,
    weakIndexCount: weak,
  };
}

function parseKline(text) {
  if (!text) return null;
  const p = String(text).split(",");
  if (p.length < 11) return null;
  return {
    date: p[0],
    open: num(p[1]),
    close: num(p[2]),
    high: num(p[3]),
    low: num(p[4]),
    volume: num(p[5]),
    amount: num(p[6]),
    pct: num(p[8]),
    turnover: num(p[10]),
  };
}

function average(values) {
  const valid = values.filter((v) => Number.isFinite(v));
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : 0;
}

function buildSectors(quotes) {
  const map = new Map();
  for (const q of quotes) {
    const key = cleanIndustry(q.industry);
    if (!map.has(key)) {
      map.set(key, {
        name: key,
        count: 0,
        riseCount: 0,
        strongCount: 0,
        limitUpCount: 0,
        totalChange: 0,
        totalAmount: 0,
        totalMainInflow: 0,
        avgChange: 0,
        score: 0,
      });
    }
    const s = map.get(key);
    s.count += 1;
    s.totalChange += q.changePct;
    s.totalAmount += q.amount;
    s.totalMainInflow += q.mainInflow;
    if (q.changePct > 0) s.riseCount += 1;
    if (q.changePct >= 5) s.strongCount += 1;
    if (q.changePct >= 9.8) s.limitUpCount += 1;
  }
  const list = Array.from(map.values());
  for (const s of list) s.avgChange = s.count ? s.totalChange / s.count : 0;
  const byChange = [...list].sort((a, b) => b.avgChange - a.avgChange);
  const byAmount = [...list].sort((a, b) => b.totalAmount - a.totalAmount);
  byChange.forEach((s, i) => { s.changeRank = i + 1; });
  byAmount.forEach((s, i) => { s.amountRank = i + 1; });
  const sectorCount = Math.max(1, list.length);
  for (const s of list) {
    const changePercentile = 1 - ((s.changeRank - 1) / sectorCount);
    const amountPercentile = 1 - ((s.amountRank - 1) / sectorCount);
    let score = 0;
    if (s.avgChange > 0) score += 4;
    if (s.avgChange > 1.5) score += 2;
    score += changePercentile * 6;
    score += amountPercentile * 3;
    score += Math.min(3, s.strongCount * 0.6);
    score += Math.min(2, s.limitUpCount * 0.8);
    if (s.totalMainInflow > 0) score += 2;
    s.score = Math.min(20, score);
  }
  return map;
}

function evaluateRealtime(q, market, sectors) {
  const sector = sectors.get(cleanIndustry(q.industry));
  const sectorScore = sector ? sector.score : 8;
  const amountYi = q.amount / 100000000;
  const floatCapYi = q.floatCap / 100000000;

  let trendScore = 0;
  if (q.changePct > 0) trendScore += 4;
  if (q.changePct >= 3) trendScore += 4;
  if (q.changePct >= 5) trendScore += 3;
  if (q.price >= q.open && q.open > 0) trendScore += 2;
  if (q.price >= q.prevClose && q.prevClose > 0) trendScore += 2;
  trendScore = clamp(trendScore, 0, 15);

  let volumeScore = 0;
  if (q.volumeRatio >= 1.2) volumeScore += 4;
  if (q.volumeRatio >= 1.8) volumeScore += 3;
  if (amountYi >= 3) volumeScore += 3;
  if (q.mainInflow > 0) volumeScore += 3;
  if (q.changePct > 0 && q.price >= q.open) volumeScore += 2;
  volumeScore = clamp(volumeScore, 0, 15);

  let catalystScore = 0;
  if (sectorScore >= 16) catalystScore += 4;
  else if (sectorScore >= 12) catalystScore += 2;
  if (sector && sector.strongCount >= 3) catalystScore += 2;
  if (sector && sector.limitUpCount >= 1) catalystScore += 1.5;
  if (q.mainInflow > 0) catalystScore += 2;
  if (q.industry && q.industry !== "-") catalystScore += 1;
  catalystScore = clamp(catalystScore, 0, 10);

  let liquidityScore = 0;
  if (amountYi >= 3) liquidityScore += 4;
  else if (amountYi >= 1.5) liquidityScore += 2;
  if (q.turnover >= 3 && q.turnover <= 15) liquidityScore += 3;
  else if (q.turnover >= 1 && q.turnover <= 20) liquidityScore += 1.5;
  if (floatCapYi >= 30 && floatCapYi <= 300) liquidityScore += 3;
  else if (floatCapYi >= 20 && floatCapYi <= 800) liquidityScore += 1.5;
  liquidityScore = clamp(liquidityScore, 0, 10);

  let riskScore = 10;
  if (q.changePct >= 8) riskScore -= 2;
  if (q.turnover > 20) riskScore -= 2;
  if (amountYi < 3) riskScore -= 2;
  if (floatCapYi > 800 || (floatCapYi > 0 && floatCapYi < 20)) riskScore -= 1.5;
  riskScore = clamp(riskScore, 0, 10);

  const buyScore = q.changePct >= 0 && q.changePct <= 7 ? 3 : 1;
  const pattern = q.changePct >= 5 ? "实时强势" : q.changePct >= 0 ? "资金活跃" : "回落观察";
  const buyPoint = q.changePct >= 7 ? "等待回踩" : q.changePct >= 0 ? "等确认" : "观察";
  const score = clamp(market.score + sectorScore + trendScore + volumeScore + catalystScore + liquidityScore + riskScore + buyScore, 0, 100);

  return {
    code: q.code,
    name: q.name,
    industry: cleanIndustry(q.industry),
    price: q.price,
    changePct: q.changePct,
    amountYi,
    turnoverPct: q.turnover,
    floatCapYi,
    score,
    rating: rating(score),
    pattern,
    buyPoint,
    stopLoss: q.price > 0 ? q.price * 0.95 : 0,
    firstTarget: q.price > 0 ? `${(q.price * 1.04).toFixed(2)}-${(q.price * 1.08).toFixed(2)}` : "--",
    reason: [
      `市场${market.score.toFixed(0)}`,
      `板块${sectorScore.toFixed(0)}`,
      `趋势${trendScore.toFixed(0)}`,
      `量价${volumeScore.toFixed(0)}`,
      `资金/题材${catalystScore.toFixed(0)}`,
      `流动性${liquidityScore.toFixed(0)}`,
      `风险${riskScore.toFixed(0)}`,
      pattern,
    ].join("；"),
  };
}

function rating(score) {
  if (score >= 85) return "重点关注";
  if (score >= 75) return "小仓/等确认";
  if (score >= 70) return "观察";
  return "低于策略线";
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

async function scan(query) {
  const minAmountYi = Number(query.get("minAmountYi") || 3);
  const minFloatCapYi = Number(query.get("minFloatCapYi") || 30);
  const maxFloatCapYi = Number(query.get("maxFloatCapYi") || 300);
  const scanLimit = Number(query.get("scanLimit") || 600);
  const resultLimit = Number(query.get("resultLimit") || 20);

  const [market, quotes] = await Promise.all([fetchMarketScore(), fetchQuotes()]);
  const mainBoard = quotes.filter(isMainBoardOrdinary).filter((q) => q.price > 0 && q.amount > 0);
  const sectors = buildSectors(mainBoard);
  const candidates = mainBoard
    .filter((q) => q.amount >= minAmountYi * 100000000)
    .filter((q) => !q.floatCap || (q.floatCap >= minFloatCapYi * 100000000 && q.floatCap <= maxFloatCapYi * 100000000))
    .sort((a, b) => {
      const sa = sectors.get(cleanIndustry(a.industry))?.score || 8;
      const sb = sectors.get(cleanIndustry(b.industry))?.score || 8;
      return (sb - sa) || (b.changePct - a.changePct) || (b.amount - a.amount);
    })
    .slice(0, scanLimit);

  const results = candidates
    .map((q) => evaluateRealtime(q, market, sectors))
    .sort((a, b) => b.score - a.score || b.amountYi - a.amountYi)
    .slice(0, resultLimit);

  const topSector = results.length
    ? Object.entries(results.reduce((acc, r) => {
        acc[r.industry] = (acc[r.industry] || 0) + 1;
        return acc;
      }, {})).sort((a, b) => b[1] - a[1])[0][0]
    : "--";

  return {
    ok: true,
    updatedAt: new Date().toISOString(),
    market,
    stats: {
      totalQuotes: quotes.length,
      mainBoardCount: mainBoard.length,
      candidateCount: candidates.length,
      resultCount: results.length,
      topScore: results[0]?.score || 0,
      topSector,
    },
    results,
  };
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
  try {
    if (requestUrl.pathname === "/api/health") {
      json(res, 200, { ok: true, time: new Date().toISOString() });
      return;
    }
    if (requestUrl.pathname === "/api/scan") {
      json(res, 200, await scan(requestUrl.searchParams));
      return;
    }
    const safePath = requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;
    const fullPath = path.normalize(path.join(PUBLIC_DIR, safePath));
    if (!fullPath.startsWith(PUBLIC_DIR)) {
      json(res, 403, { ok: false, error: "Forbidden" });
      return;
    }
    file(res, fullPath);
  } catch (error) {
    json(res, 500, {
      ok: false,
      error: error && error.message ? error.message : String(error),
    });
  }
});

server.listen(PORT, HOST, () => {
  logLine(`大A短线选股网站已启动：http://${HOST}:${PORT}`);
  console.log(`大A短线选股网站已启动：http://${HOST}:${PORT}`);
});
