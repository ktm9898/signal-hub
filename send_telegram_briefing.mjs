/**
 * Signal Hub - Daily Telegram Briefing (08:00 KST)
 * Reuses adapters.js directly so web dashboard & Telegram numbers stay 100% identical.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Minimal browser shim so adapters.js + external bundles run natively in Node.js
globalThis.window = globalThis;
globalThis.document = {
  getElementById: () => null,
  createElement: () => ({}),
  head: {
    appendChild(s) {
      fetch(s.src)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.text();
        })
        .then((code) => {
          vm.runInThisContext(code);
          if (s.onload) s.onload();
        })
        .catch((err) => {
          if (s.onerror) s.onerror(err);
        });
    },
  },
};

// Load adapters.js into global context
const adaptersCode = fs.readFileSync(path.join(__dirname, "adapters.js"), "utf8");
vm.runInThisContext(adaptersCode);

function esc(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function fmtPct(v, digits = 2) {
  if (v == null || isNaN(v)) return "-";
  return `${Number(v) > 0 ? "+" : ""}${Number(v).toFixed(digits)}%`;
}

function fmtPrice(v, isKR) {
  if (v == null || isNaN(v) || v === 0) return "-";
  return isKR ? `${Math.round(v).toLocaleString()}원` : `$${Number(v).toFixed(2)}`;
}

function stripHtml(str) {
  return String(str || "").replace(/<[^>]*>/g, "");
}

function getKstDateString() {
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  return kst.toISOString().slice(0, 10);
}

function buildStockBlock(res) {
  if (!res || res.status !== "ok") {
    return `<blockquote><b>Stock Signal</b>\n조회 실패 (${esc(res?.message || "오류")})</blockquote>`;
  }
  const buyDetail =
    res.totalBuyCount > 0 ? ` (신규 ${res.newBuyCount} · 물타기 ${res.scaleInCount})` : "";
  const holdDetail =
    res.holdingCount > 0 ? ` (${res.holdingCount}종목 · +${res.gainCount} / -${res.lossCount})` : "";
  const lines = [
    `<b>Stock Signal</b> · ${esc(res.badgeText)}`,
    `오늘 매수 ${res.totalBuyCount}${buyDetail} · 매도 ${res.sellCount}`,
    `수익률 <b>${esc(fmtPct(res.avgReturnPct))}</b>${esc(holdDetail)}`,
    `<i>${esc(res.directive)}</i>`,
  ];
  return `<blockquote>${lines.join("\n")}</blockquote>`;
}

function buildAssetBlock(res) {
  if (!res || res.status !== "ok") {
    return `<blockquote><b>Asset Signal</b>\n조회 실패 (${esc(res?.message || "오류")})</blockquote>`;
  }
  const lines = [
    `<b>Asset Signal</b> · ${esc(res.stateLabel)}`,
    `${esc(res.benchmarkName)} MDD ${esc(fmtPct(res.benchmarkMDD, 1))} · 수익률 <b>${esc(fmtPct(res.liveReturnPct))}</b>`,
    `비중 ${esc(res.actualWeightsText)}`,
    `<i>${esc(res.directive)}</i>`,
  ];
  return `<blockquote>${lines.join("\n")}</blockquote>`;
}

function buildDcaBlock(res) {
  if (!res || res.status !== "ok") {
    return `<blockquote><b>DCA Signal</b>\n조회 실패 (${esc(res?.message || "오류")})</blockquote>`;
  }
  const lines = [
    `<b>DCA Signal</b> · ${esc(res.badgeText)}`,
    `진행 ${res.cycleRound}/${res.portions} (${res.progressPct}%) · 수익률 <b>${esc(fmtPct(res.pnlPct))}</b>`,
    `목표까지 ${esc(fmtPct(res.targetDelta, 1))} (${esc(fmtPrice(res.targetPrice, res.isKR))})`,
    `<i>${esc(res.directive)}</i>`,
  ];
  return `<blockquote>${lines.join("\n")}</blockquote>`;
}

function buildTrendBlock(res) {
  if (!res || res.status !== "ok") {
    return `<blockquote><b>Trend Signal</b>\n조회 실패 (${esc(res?.message || "오류")})</blockquote>`;
  }
  const enabledAssets = (res.assets || []).filter((a) => a.enabled);
  const targetAssets = enabledAssets.length ? enabledAssets : (res.assets || []);
  const assetLines = targetAssets.map(
    (a) => `${esc(a.label)} ${esc(a.statusText)} · ${esc(stripHtml(a.subText))}`
  );
  const lines = [
    `<b>Trend Signal</b> · ${esc(res.badgeText)}`,
    ...assetLines,
    `<i>${esc(res.directive)}</i>`,
  ];
  return `<blockquote>${lines.join("\n")}</blockquote>`;
}

async function main() {
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || "").trim();
  const pin = (process.env.AUTH_PIN || "").trim();
  const dryRun = process.env.DRY_RUN === "1";

  if (!dryRun && (!botToken || !chatId)) {
    console.error("[ERROR] TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set.");
    process.exit(1);
  }

  const cfg = globalThis.SignalHubAdapters.DEFAULT_CONFIG;
  const safeCall = (fn) => fn().catch((err) => ({ status: "error", message: err.message }));

  console.log("[INFO] Fetching all 4 signals...");
  const [stock, asset, dca, trend] = await Promise.all([
    safeCall(() => globalThis.SignalHubAdapters.fetchStockSignal(cfg.stock, pin)),
    safeCall(() => globalThis.SignalHubAdapters.fetchAssetSignal(cfg.asset, pin)),
    safeCall(() => globalThis.SignalHubAdapters.fetchDcaSignal(cfg.dca)),
    safeCall(() => globalThis.SignalHubAdapters.fetchTrendSignal(cfg.trend)),
  ]);

  const results = [stock, asset, dca, trend];
  const actionCnt = results.filter((r) => r && r.status === "ok" && r.hasAction).length;
  const holdCnt = results.filter((r) => r && r.status === "ok" && !r.hasAction).length;

  const todayStr = getKstDateString();
  const summaryParts = [];
  if (actionCnt > 0) summaryParts.push(`액션 ${actionCnt}`);
  summaryParts.push(`유지 ${holdCnt}`);

  const message = [
    `<b>Signal Hub Daily</b> · ${esc(todayStr)}`,
    `<code>${summaryParts.join(" · ")}</code>`,
    "",
    buildStockBlock(stock),
    "",
    buildAssetBlock(asset),
    "",
    buildDcaBlock(dca),
    "",
    buildTrendBlock(trend),
    "",
    `<a href="https://ktm9898.github.io/signal-hub/">Signal Hub 열기</a>`,
  ].join("\n");

  if (dryRun) {
    console.log("--- DRY RUN MESSAGE ---\n" + message);
    return;
  }

  const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: message,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });

  const body = await resp.json();
  if (!resp.ok || !body.ok) {
    console.error("[ERROR] Telegram API failed:", JSON.stringify(body));
    process.exit(1);
  }

  console.log("[INFO] Daily Telegram briefing sent successfully.");
}

main().catch((err) => {
  console.error("[ERROR]", err);
  process.exit(1);
});
