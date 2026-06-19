let latestResults = [];

const $ = (id) => document.getElementById(id);

function fmt(value, digits = 2) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : "--";
}

function updateClock() {
  $("clock").textContent = new Date().toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function scoreClass(score) {
  if (score >= 85) return "score-hot";
  if (score >= 75) return "score-mid";
  return "score-low";
}

function changeClass(change) {
  return Number(change) >= 0 ? "up" : "down";
}

function setLoading(loading) {
  $("scanBtn").disabled = loading;
  $("scanBtn").textContent = loading ? "筛选中" : "开始筛选";
}

function renderStats(data) {
  const stats = data.stats || {};
  const market = data.market || {};
  $("mainBoardCount").textContent = stats.mainBoardCount || "--";
  $("candidateCount").textContent = stats.candidateCount || "--";
  $("resultCount").textContent = stats.resultCount || 0;
  $("topScore").textContent = stats.topScore ? fmt(stats.topScore, 1) : "--";
  $("topSector").textContent = stats.topSector || "--";
  $("marketScore").textContent = Number.isFinite(market.score) ? `${fmt(market.score, 1)}/15` : "--";

  const score = Number(stats.topScore || 0);
  $("scoreValue").textContent = score ? Math.round(score) : "--";
  $("scoreCaption").textContent = score >= 85 ? "强烈看多" : score >= 75 ? "可小仓确认" : score ? "观察为主" : "等待扫描";
  document.querySelector(".gauge").style.setProperty("--score", score);
}

function renderCandidates(results) {
  latestResults = results || [];
  const list = $("candidateList");
  if (!latestResults.length) {
    list.innerHTML = `<div class="empty">暂无候选股票。可以扩大扫描上限或降低成交额/市值过滤后重试。</div>`;
    return;
  }
  list.innerHTML = latestResults.map((item, index) => `
    <article class="stock-card" data-index="${index}">
      <div class="stock-name">
        <strong>${item.name}</strong>
        <span>${item.code} · ${item.industry}</span>
      </div>
      <div class="data-cell">
        <span>现价</span>
        <strong>${fmt(item.price)}</strong>
      </div>
      <div class="data-cell">
        <span>当日涨跌幅</span>
        <strong class="${changeClass(item.changePct)}">${fmt(item.changePct)}%</strong>
      </div>
      <div class="data-cell">
        <span>推荐评分</span>
        <strong class="${scoreClass(item.score)}">${fmt(item.score, 1)}</strong>
      </div>
      <div class="data-cell">
        <span>形态 / 买点</span>
        <strong>${item.pattern} / ${item.buyPoint}</strong>
      </div>
      <div class="arrow">›</div>
    </article>
  `).join("");
}

function showDetail(item) {
  $("detailName").textContent = item.name;
  $("detailCode").textContent = `${item.code} · ${item.industry}`;
  $("detailPrice").textContent = `${fmt(item.price)}  ${fmt(item.changePct)}%`;
  $("detailPrice").className = changeClass(item.changePct);
  $("detailScore").textContent = `${fmt(item.score, 1)}分`;
  $("detailScore").className = scoreClass(item.score);

  const fields = [
    ["推荐评级", item.rating],
    ["形态", item.pattern],
    ["买点", item.buyPoint],
    ["成交额", `${fmt(item.amountYi)} 亿`],
    ["换手率", `${fmt(item.turnoverPct)}%`],
    ["流通市值", `${fmt(item.floatCapYi, 1)} 亿`],
    ["止损参考", fmt(item.stopLoss)],
    ["第一止盈", item.firstTarget],
  ];
  $("detailGrid").innerHTML = fields.map(([k, v]) => `
    <div class="detail-item"><span>${k}</span><strong>${v}</strong></div>
  `).join("");
  $("detailReason").textContent = item.reason || "";
  $("detailModal").hidden = false;
}

function exportCsv() {
  if (!latestResults.length) return;
  const header = ["代码", "名称", "行业", "现价", "涨跌幅", "成交额(亿)", "换手率", "流通市值(亿)", "评分", "评级", "形态", "买点", "止损", "第一止盈", "理由"];
  const rows = latestResults.map((r) => [
    r.code, r.name, r.industry, fmt(r.price), `${fmt(r.changePct)}%`, fmt(r.amountYi), `${fmt(r.turnoverPct)}%`,
    fmt(r.floatCapYi, 1), fmt(r.score, 1), r.rating, r.pattern, r.buyPoint, fmt(r.stopLoss), r.firstTarget, r.reason,
  ]);
  const csv = [header, ...rows].map((row) => row.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `大A短线选股_${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function scan() {
  setLoading(true);
  $("candidateList").innerHTML = `<div class="empty">正在连接行情接口并计算 Top20...</div>`;
  try {
    const params = new URLSearchParams({
      minAmountYi: $("minAmount").value,
      minFloatCapYi: $("minFloat").value,
      maxFloatCapYi: $("maxFloat").value,
      scanLimit: $("scanLimit").value,
      resultLimit: "20",
    });
    const response = await fetch(`/api/scan?${params.toString()}`, { cache: "no-store" });
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || "筛选失败");
    renderStats(data);
    renderCandidates(data.results);
  } catch (error) {
    $("candidateList").innerHTML = `<div class="empty">行情连接失败：${error.message}</div>`;
  } finally {
    setLoading(false);
  }
}

updateClock();
setInterval(updateClock, 15000);
$("scanBtn").addEventListener("click", scan);
$("exportBtn").addEventListener("click", exportCsv);
$("candidateList").addEventListener("click", (event) => {
  const card = event.target.closest(".stock-card");
  if (!card) return;
  const item = latestResults[Number(card.dataset.index)];
  if (item) showDetail(item);
});
$("closeModal").addEventListener("click", () => { $("detailModal").hidden = true; });
$("detailModal").addEventListener("click", (event) => {
  if (event.target.id === "detailModal") $("detailModal").hidden = true;
});
