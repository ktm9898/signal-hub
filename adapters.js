/**
 * Signal Hub - Data Adapters & Live Calculators
 * Connects to Stock Signal, Asset Signal, DCA Signal, and Trend Signal
 */
(function (global) {
  "use strict";

  const DEFAULT_CONFIG = {
    stock: {
      name: "Stock Signal",
      appUrl: "https://ktm9898.github.io/stock-signal/",
      backtestUrl: "https://ktm9898.github.io/stock-signal/admin.html",
      gasUrl: "https://script.google.com/macros/s/AKfycbw5oIiLoVYFFriMuCWckamUqrwDVf4S6TB_Tm7-FeycGeTheEZKfaFuIijT_N9HYNhH/exec",
    },
    asset: {
      name: "Asset Signal",
      appUrl: "https://ktm9898.github.io/asset-signal/",
      backtestUrl: "https://ktm9898.github.io/asset-signal/admin.html",
      gasUrl: "https://script.google.com/macros/s/AKfycbwnJXm6B3ZrS0jp5dsoKV6n3ghCOOtjxcSzAVtVlZ3nCk6MwZIKgMVV6e7FJcdM0PaZ4A/exec",
      historyUrl: "https://ktm9898.github.io/asset-signal/data/etf_history.json",
    },
    dca: {
      name: "DCA Signal",
      appUrl: "https://ktm9898.github.io/dca-signal/",
      backtestUrl: "https://ktm9898.github.io/dca-signal/backtest.html",
      gasUrl: "https://script.google.com/macros/s/AKfycbw_mOf0ej-maqAf7HIxZBSjcc4tnFPrH-_CjwzcVar-kxR5KepZDvou_EQKvRJMAykUYg/exec",
      bundleUrl: "https://ktm9898.github.io/dca-signal/data_bundle.js",
    },
    trend: {
      name: "Trend Signal",
      appUrl: "https://ktm9898.github.io/trend-signal/",
      backtestUrl: "https://ktm9898.github.io/trend-signal/backtest.html",
      gasUrl: "https://script.google.com/macros/s/AKfycbyYyNLxwyl_oS0l9e-JzQKs2EBxD2OXJ_kzv-NMmw-sGWN9KDsGxHj9duSr2V04yakxUg/exec",
      bundleUrl: "https://ktm9898.github.io/trend-signal/data_bundle.js",
      engineUrl: "https://ktm9898.github.io/trend-signal/trend_engine.js",
    },
  };

  const KR_ETF_SHORT = {
    "069500.KS": "KODEX200",
    "069500": "KODEX200",
    "122630.KS": "KODEX레버",
    "122630": "KODEX레버",
    "379800.KS": "나스닥100",
    "379800": "나스닥100",
    "379810.KS": "S&P500",
    "379810": "S&P500",
    "448290.KS": "미배당다우",
    "448290": "미배당다우",
    "453850.KS": "미30년국채",
    "453850": "미30년국채",
    "252670.KS": "인버스2X",
    "252670": "인버스2X",
  };

  const BENCHMARK_NAME_MAP = {
    "^NDX": "나스닥100",
    "NDX": "나스닥100",
    "QQQ": "나스닥100",
    "379800.KS": "나스닥100",
    "^IXIC": "나스닥종합",
    "IXIC": "나스닥종합",
    "^GSPC": "S&P500",
    "GSPC": "S&P500",
    "SPX": "S&P500",
    "SPY": "S&P500",
    "379810.KS": "S&P500",
    "^KS200": "코스피200",
    "KS200": "코스피200",
    "069500.KS": "코스피200",
    "^SOX": "반도체",
    "SOXX": "반도체",
  };

  const TREND_SHORT_NAME = {
    QQQ: "나스닥100",
    SPY: "S&P500",
    "069500.KS": "코스피200",
  };

  function shortTicker(t) {
    if (!t) return "-";
    const key = String(t).trim().toUpperCase();
    if (KR_ETF_SHORT[key]) return KR_ETF_SHORT[key];
    return key.replace(".KS", "");
  }

  function formatBenchmarkName(bm) {
    if (!bm) return "-";
    const key = String(bm).trim().toUpperCase();
    return BENCHMARK_NAME_MAP[key] || shortTicker(key);
  }

  function fmtMarketPrice(v, market) {
    if (v == null || isNaN(v) || v <= 0) return "-";
    return market === "KR" ? Math.round(v).toLocaleString() + "원" : "$" + Number(v).toFixed(1);
  }

  function extractYMD(raw) {
    if (!raw) return "";
    const s = String(raw).trim();
    if (!s || s === "-") return "";
    if (/^\d{4}-\d{2}-\d{2}T.*Z$/i.test(s)) {
      const d = new Date(s);
      if (!isNaN(d.getTime())) {
        const kst = new Date(d.getTime() + 9 * 3600 * 1000);
        return kst.toISOString().slice(0, 10);
      }
    }
    const m = s.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    if (m) {
      return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    }
    return "";
  }

  function parseJsonSafe(raw, fallback) {
    if (raw && typeof raw === "object") return raw;
    if (typeof raw === "string" && raw.trim()) {
      try {
        return JSON.parse(raw);
      } catch (e) {}
    }
    return fallback;
  }

  function loadExternalScript(url, id) {
    return new Promise((resolve, reject) => {
      const existing = document.getElementById(id);
      if (existing) existing.remove();
      const s = document.createElement("script");
      s.id = id;
      s.src = `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`스크립트 로드 실패: ${url}`));
      document.head.appendChild(s);
    });
  }

  async function fetchJsonWithTimeout(url, timeoutMs = 15000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { signal: ctrl.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // =========================================================================
  // 1. Stock Signal Adapter (Today-only signals, matches Telegram summary)
  // =========================================================================
  async function fetchStockSignal(cfg, pin) {
    const base = cfg.gasUrl;
    if (!base) return { status: "unconfigured" };

    const pinQ = pin ? `&pin=${encodeURIComponent(pin)}` : "";
    const [allData, slotsData] = await Promise.all([
      fetchJsonWithTimeout(`${base}?action=all${pinQ}`),
      fetchJsonWithTimeout(`${base}?action=get_strategy_slots${pinQ}`).catch(() => null),
    ]);

    if (allData && allData.pinRequired && (allData.status === "error" || allData.success === false)) {
      return { status: "pin_required", message: allData.message || "PIN 필요" };
    }

    const buyCandidates = Array.isArray(allData.buyCandidates) ? allData.buyCandidates : [];
    const sellSignals = Array.isArray(allData.sellSignals) ? allData.sellSignals : [];
    const holdingsStatus = Array.isArray(allData.holdingsStatus) ? allData.holdingsStatus : [];
    const userHoldings = Array.isArray(allData.userHoldings) ? allData.userHoldings : [];

    // Latest trading date strictly from signal/holdings sheets (exclude Execution_Logs)
    const tradingDates = [];
    holdingsStatus.forEach((h) => { const d = extractYMD(h.Date); if (d) tradingDates.push(d); });
    buyCandidates.forEach((c) => { const d = extractYMD(c.Date); if (d) tradingDates.push(d); });
    sellSignals.forEach((s) => { const d = extractYMD(s.Date); if (d) tradingDates.push(d); });
    tradingDates.sort();
    const latestDate = tradingDates.length ? tradingDates[tradingDates.length - 1] : "-";

    const normTk = (raw) => {
      const s = String(raw || "").trim().toUpperCase();
      return /^\d+$/.test(s) ? s.padStart(6, "0") : s;
    };

    // Deduplicate buy candidates identically to stock-signal/index.html
    const uniqueBuys = [];
    buyCandidates.forEach((c) => {
      const stage = String(c.Stage || c.stage || c.Priority || c.priority || "");
      if (stage.includes("관심종목") || stage.includes("진입대기")) return;
      const tk = normTk(c.Ticker || c.ticker || c.code);
      const ymd = extractYMD(c.Date || c.date);
      const close = Number(c.ClosePrice || c.price || c.close || 0);
      const adx = Number(c.ADX || c.adx);
      const dup = uniqueBuys.some(
        (p) => p.tk === tk && (p.ymd === ymd || (Math.abs(p.adx - adx) < 0.01 && p.close === close && close > 0))
      );
      if (!dup) uniqueBuys.push({ tk, ymd, close, adx, stage });
    });

    let newBuyCount = 0;
    let scaleInCount = 0;
    uniqueBuys.forEach((b) => {
      if (latestDate !== "-" && b.ymd !== latestDate) return;
      if (b.stage.includes("물타기")) scaleInCount += 1;
      else newBuyCount += 1;
    });
    const cumBuyCount = uniqueBuys.length;

    // Deduplicate sell signals by ticker identically to stock-signal/index.html (combinedSellMap)
    const uniqueSellTickers = new Set();
    sellSignals.forEach((s) => {
      const tk = normTk(s.Ticker || s.ticker || s.code);
      if (tk) uniqueSellTickers.add(tk);
    });
    const cumSellCount = uniqueSellTickers.size;
    const sellCount = sellSignals.filter((s) => latestDate === "-" || extractYMD(s.Date) === latestDate).length;
    const totalBuyCount = newBuyCount + scaleInCount;
    const holdingCount = holdingsStatus.length || userHoldings.length;

    const validReturns = [];
    holdingsStatus.forEach((h) => {
      const raw = h.ReturnRate ?? h.returnRate;
      const num = parseFloat(String(raw ?? "").replace("%", ""));
      if (!isNaN(num)) validReturns.push(num);
    });
    const avgReturnPct = validReturns.length
      ? validReturns.reduce((a, b) => a + b, 0) / validReturns.length
      : null;
    const gainCount = validReturns.filter((r) => r > 0).length;
    const lossCount = validReturns.filter((r) => r < 0).length;

    let strategyName = "활성 전략";
    let slotStartDate = "";
    const activeId = allData.activeSlotId || (slotsData && slotsData.activeSlotId);
    if (slotsData && Array.isArray(slotsData.slots)) {
      const active =
        slotsData.slots.find((s) => s.isActive) ||
        slotsData.slots.find((s) => String(s.id) === String(activeId));
      if (active) {
        if (active.name) strategyName = `#${active.id}. ${active.name}`;
        slotStartDate = extractYMD(active.startDate);
      }
    }

    const holdingDates = userHoldings
      .map((h) => extractYMD(h.DateAdded || h.dateAdded))
      .filter(Boolean)
      .sort();
    const startDate = holdingDates[0] || slotStartDate || "";

    const hasAction = totalBuyCount > 0 || sellCount > 0;
    const badgeText = `매수 ${cumBuyCount} · 매도 ${cumSellCount}`;
    let badgeTone = "neutral";
    let directive = "오늘 매매 신호 없음 · 기존 보유 유지";

    if (sellCount > 0 && totalBuyCount > 0) {
      badgeTone = "amber";
      directive = `오늘 매수 ${totalBuyCount}건 · 매도 ${sellCount}건 확인`;
    } else if (sellCount > 0) {
      badgeTone = "red";
      directive = `오늘 매도 신호 ${sellCount}건 확인`;
    } else if (totalBuyCount > 0) {
      badgeTone = "blue";
      directive = `오늘 매수 ${totalBuyCount}건 확인 (신규 ${newBuyCount} · 물타기 ${scaleInCount})`;
    }

    return {
      status: "ok",
      hasAction,
      strategyName,
      startDate,
      latestDate,
      badgeText,
      badgeTone,
      directive,
      newBuyCount,
      scaleInCount,
      totalBuyCount,
      sellCount,
      holdingCount,
      avgReturnPct,
      gainCount,
      lossCount,
    };
  }

  // =========================================================================
  // 2. Asset Signal Adapter (Live Return + Actual Drifted Weights)
  // =========================================================================
  function normalizeWeights(wDict) {
    const norm = {};
    let total = 0;
    Object.keys(wDict || {}).forEach((k) => {
      const val = parseFloat(wDict[k]) || 0;
      norm[k] = val;
      total += val;
    });
    if (total > 0) {
      Object.keys(norm).forEach((k) => { norm[k] /= total; });
    }
    return norm;
  }

  function runAssetLiveSimulation(activeStrat, sDate, ds) {
    if (!activeStrat || !ds || !ds.dates || !ds.universe || !sDate) return null;
    const allDates = ds.dates;
    let sIdx = allDates.findIndex((d) => d >= sDate);
    if (sIdx === -1) sIdx = allDates.length > 0 ? allDates.length - 1 : 0;
    const dates = allDates.slice(sIdx);
    const numDays = dates.length;
    if (numDays === 0) return null;

    const initialCapital = 100000000;
    const baseWeights = activeStrat.baseWeights || { SCHD: 0.6, QQQ: 0.4 };
    const normBase = normalizeWeights(baseWeights);
    const stages = [...(activeStrat.dropStages || [])].sort((a, b) => b.threshold - a.threshold);
    const gainPct = activeStrat.gainThresholdPct != null ? Number(activeStrat.gainThresholdPct) : 20.0;
    const baseRecPct = activeStrat.baseRecoveryPct != null ? Number(activeStrat.baseRecoveryPct) : 0.0;
    let rawFee = parseFloat(activeStrat.feeRate);
    if (isNaN(rawFee) || rawFee < 0) rawFee = 0.15;
    if (rawFee > 0 && rawFee < 0.05) rawFee *= 100.0;
    const feeRate = rawFee / 100.0;

    const allTickers = new Set(Object.keys(baseWeights));
    stages.forEach((stg) => Object.keys(stg.weights || {}).forEach((t) => allTickers.add(t)));
    const bmTicker = activeStrat.benchmark || "^NDX";
    allTickers.add(bmTicker);
    if (ds.universe["^NDX"]) allTickers.add("^NDX");
    if (ds.universe["QQQ"]) allTickers.add("QQQ");

    const prices = {};
    allTickers.forEach((t) => {
      const asset = ds.universe[t];
      if (asset && asset.adjClose && asset.adjClose.length > 0) prices[t] = asset.adjClose.slice(sIdx);
      else if (asset && asset.close && asset.close.length > 0) prices[t] = asset.close.slice(sIdx);
      else prices[t] = new Array(numDays).fill(1.0);
    });

    const bmPrices = prices[bmTicker] || prices["^NDX"] || prices["QQQ"] || new Array(numDays).fill(1.0);
    const fullBmAsset = ds.universe[bmTicker] || ds.universe["^NDX"] || ds.universe["QQQ"];
    const fullBmPrices = (fullBmAsset && (fullBmAsset.adjClose || fullBmAsset.close)) || bmPrices;
    let preMax = 0;
    for (let i = 0; i < sIdx; i++) {
      if (fullBmPrices[i] > preMax) preMax = fullBmPrices[i];
    }

    const holdings = {};
    allTickers.forEach((t) => {
      const w = normBase[t] || 0;
      holdings[t] = prices[t][0] > 0 ? (initialCapital * w * (1 - feeRate)) / prices[t][0] : 0;
    });

    let currentStageIdx = -1;
    let lastRebalanceNAV = initialCapital;
    let dropEntryPeak = 0;
    let currentBMPeak = preMax > 0 ? preMax : (bmPrices[0] || 0);
    let finalNAV = initialCapital;
    let pendingRebalance = null;
    let hasRebalanceToday = false;
    let todayTriggerReason = "";

    for (let day = 0; day < numDays; day++) {
      if (pendingRebalance) {
        let openNAV = 0;
        allTickers.forEach((t) => { openNAV += holdings[t] * prices[t][day]; });
        const pWeights = pendingRebalance.targetWeights;
        allTickers.forEach((t) => {
          const tw = pWeights[t] || 0;
          const p = prices[t][day];
          if (p > 0) {
            const targetVal = openNAV * tw;
            const tradeVal = Math.abs(targetVal - holdings[t] * p);
            holdings[t] = (targetVal - tradeVal * feeRate) / p;
          } else {
            holdings[t] = 0;
          }
        });
        let postNAV = 0;
        allTickers.forEach((t) => { postNAV += holdings[t] * prices[t][day]; });
        currentStageIdx = pendingRebalance.nextStageIdx;
        lastRebalanceNAV = postNAV;
        pendingRebalance = null;
      }

      let currentNAV = 0;
      allTickers.forEach((t) => { currentNAV += holdings[t] * prices[t][day]; });
      const currentP = bmPrices[day];
      if (currentP > currentBMPeak) currentBMPeak = currentP;
      const currentBM_DD = currentBMPeak > 0 ? ((currentP - currentBMPeak) / currentBMPeak) * 100 : 0;

      let targetWeights = null;
      let triggerReason = "";
      let nextStageIdx = currentStageIdx;

      if (stages.length > 0) {
        if (currentStageIdx < 0) {
          let deepestIdx = -1;
          for (let i = 0; i < stages.length; i++) {
            if (currentBM_DD <= stages[i].threshold) deepestIdx = i;
          }
          if (deepestIdx >= 0) {
            nextStageIdx = deepestIdx;
            targetWeights = normalizeWeights(stages[deepestIdx].weights);
            triggerReason = `${stages[deepestIdx].name || (deepestIdx + 1) + "차 하락"} 진입`;
            dropEntryPeak = currentBMPeak;
          } else if (gainPct > 0) {
            const curGain = ((currentNAV - lastRebalanceNAV) / lastRebalanceNAV) * 100;
            if (curGain >= gainPct) {
              targetWeights = normBase;
              triggerReason = `이익실현 +${curGain.toFixed(1)}%`;
              nextStageIdx = -1;
            }
          }
        } else {
          let deeperIdx = currentStageIdx;
          for (let i = currentStageIdx + 1; i < stages.length; i++) {
            if (currentBM_DD <= stages[i].threshold) deeperIdx = i;
          }
          if (deeperIdx > currentStageIdx) {
            nextStageIdx = deeperIdx;
            targetWeights = normalizeWeights(stages[deeperIdx].weights);
            triggerReason = `${stages[deeperIdx].name || (deeperIdx + 1) + "차 하락"} 추가 진입`;
          } else if (currentStageIdx > 0) {
            if (currentBM_DD >= stages[currentStageIdx - 1].threshold) {
              nextStageIdx = currentStageIdx - 1;
              targetWeights = normalizeWeights(stages[nextStageIdx].weights);
              triggerReason = `${stages[nextStageIdx].name || (nextStageIdx + 1) + "차 하락"} 복귀`;
            }
          } else {
            const gainFromPeak = dropEntryPeak > 0 ? ((currentP - dropEntryPeak) / dropEntryPeak) * 100 : currentBM_DD;
            if (gainFromPeak >= baseRecPct) {
              nextStageIdx = -1;
              targetWeights = normBase;
              triggerReason = "기본 비중 복귀";
              dropEntryPeak = 0;
            }
          }
        }
      } else if (gainPct > 0) {
        const curGain = ((currentNAV - lastRebalanceNAV) / lastRebalanceNAV) * 100;
        if (curGain >= gainPct) {
          targetWeights = normBase;
          triggerReason = `이익실현 +${curGain.toFixed(1)}%`;
          nextStageIdx = -1;
        }
      }

      if (targetWeights) {
        if (day < numDays - 1) {
          pendingRebalance = { targetWeights, nextStageIdx };
        } else {
          hasRebalanceToday = true;
          todayTriggerReason = triggerReason;
        }
      }

      finalNAV = currentNAV;
    }

    const lastDay = numDays - 1;
    const driftedWeights = [];
    allTickers.forEach((t) => {
      const val = holdings[t] * prices[t][lastDay];
      const wPct = finalNAV > 0 ? (val / finalNAV) * 100 : 0;
      if (wPct >= 0.5) {
        driftedWeights.push({ ticker: t, label: shortTicker(t), pct: Math.round(wPct) });
      }
    });
    driftedWeights.sort((a, b) => b.pct - a.pct);

    const totalReturnPct = ((finalNAV - initialCapital) / initialCapital) * 100;
    const currentStage = currentStageIdx >= 0 && stages[currentStageIdx] ? stages[currentStageIdx] : null;
    return {
      totalReturnPct,
      driftedWeights,
      hasRebalanceToday,
      todayTriggerReason,
      currentStageThreshold: currentStage ? Number(currentStage.threshold) : null,
      latestDate: dates[lastDay],
    };
  }

  async function fetchAssetSignal(cfg, pin) {
    const base = cfg.gasUrl;
    if (!base) return { status: "unconfigured" };

    const pinQ = pin ? `&pin=${encodeURIComponent(pin)}` : "";
    const [allData, slotsData, etfHistory] = await Promise.all([
      fetchJsonWithTimeout(`${base}?action=all${pinQ}`),
      fetchJsonWithTimeout(`${base}?action=get_strategy_slots${pinQ}`).catch(() => null),
      fetchJsonWithTimeout(`${cfg.historyUrl}?t=${Date.now()}`, 15000).catch(() => null),
    ]);

    if (allData && allData.pinRequired && (allData.status === "error" || allData.success === false)) {
      return { status: "pin_required", message: allData.message || "PIN 필요" };
    }

    const signals = Array.isArray(allData.portfolioSignals) ? allData.portfolioSignals : [];
    const latest = signals[0] || {};

    let strategyName = "자산배분 전략";
    const activeId = allData.activeSlotId || (slotsData && slotsData.activeSlotId);
    let activeSlot = null;
    if (slotsData && Array.isArray(slotsData.slots)) {
      activeSlot =
        slotsData.slots.find((s) => s.isActive) ||
        slotsData.slots.find((s) => String(s.id) === String(activeId));
      if (activeSlot && activeSlot.name) {
        strategyName = `#${activeSlot.id}. ${activeSlot.name}`;
      }
    }

    const startDate = extractYMD(allData.rebalanceDate || (slotsData && slotsData.rebalanceDate));
    const sim = runAssetLiveSimulation(activeSlot, startDate, etfHistory);

    const benchmarkRaw = latest.Benchmark || (activeSlot && activeSlot.benchmark) || "QQQ";
    const benchmarkName = formatBenchmarkName(benchmarkRaw);
    const mddRaw = parseFloat(latest.BenchmarkMDD);
    const benchmarkMDD = isNaN(mddRaw) ? 0 : mddRaw;
    const currentState = String(latest.CurrentState || "정상 운용");
    const targetWeights = parseJsonSafe(latest.TargetWeights, activeSlot ? activeSlot.baseWeights : {});
    const deltaWeights = parseJsonSafe(latest.DeltaWeights, {});

    const fallbackWeights = Object.entries(targetWeights || {})
      .map(([ticker, w]) => {
        const num = Number(w) || 0;
        const pct = num > 1.0 ? Math.round(num) : Math.round(num * 100);
        return { ticker, label: shortTicker(ticker), pct };
      })
      .filter((x) => x.pct > 0)
      .sort((a, b) => b.pct - a.pct);

    const actualWeights = sim && sim.driftedWeights.length ? sim.driftedWeights : fallbackWeights;
    const actualWeightsText = actualWeights.map((w) => `${w.label} ${w.pct}%`).join(" · ") || "-";

    const deltaItems = Object.entries(deltaWeights || {})
      .map(([ticker, d]) => {
        const dRaw = Number(d) || 0;
        const deltaPct = Math.abs(dRaw) > 1.0 ? Math.round(dRaw) : Math.round(dRaw * 100);
        return { label: shortTicker(ticker), deltaPct };
      })
      .filter((x) => Math.abs(x.deltaPct) >= 1);

    const needsRebalance = Boolean((sim && sim.hasRebalanceToday) || deltaItems.length > 0);

    let shortState = currentState;
    let badgeTone = "green";
    if (currentState.includes("하락") || currentState.includes("폭락") || currentState.includes("MDD") || currentState.includes("진입")) {
      badgeTone = "red";
    } else if (currentState.includes("복귀") || currentState.includes("익절") || currentState.includes("리밸런싱") || needsRebalance) {
      badgeTone = "amber";
    }
    if (shortState.includes("(")) {
      shortState = shortState.split("(")[0].trim();
    }

    // Attach drop stage threshold % next to state label (e.g. "1차 하락 (-10%)")
    let stageThreshold = sim ? sim.currentStageThreshold : null;
    if (stageThreshold == null && activeSlot && Array.isArray(activeSlot.dropStages)) {
      const stagesSorted = [...activeSlot.dropStages].sort((a, b) => b.threshold - a.threshold);
      const numMatch = shortState.match(/(\d+)\s*차/);
      if (numMatch) {
        const idx = parseInt(numMatch[1], 10) - 1;
        if (stagesSorted[idx] && stagesSorted[idx].threshold != null) {
          stageThreshold = Number(stagesSorted[idx].threshold);
        }
      }
    }
    const stateSubLabel =
      stageThreshold != null && !isNaN(stageThreshold) && (shortState.includes("하락") || shortState.includes("폭락") || shortState.includes("진입"))
        ? `${shortState} (${stageThreshold > 0 ? -stageThreshold : stageThreshold}%)`
        : (shortState || "정상");

    const latestDate = extractYMD(latest.Date || (sim && sim.latestDate) || latest.UpdatedAt) || "-";
    const liveReturnPct = sim ? sim.totalReturnPct : null;

    let directive = "리밸런싱 없음 · 현재 비중 유지";
    if (sim && sim.hasRebalanceToday && sim.todayTriggerReason) {
      directive = `리밸런싱 필요 · ${sim.todayTriggerReason}`;
    } else if (deltaItems.length > 0) {
      directive = `리밸런싱 필요 · ${deltaItems.map((d) => `${d.label} ${d.deltaPct > 0 ? "+" : ""}${d.deltaPct}%`).join(" / ")}`;
    }

    return {
      status: "ok",
      hasAction: needsRebalance,
      strategyName,
      startDate,
      latestDate,
      badgeText: needsRebalance ? "리밸런싱" : shortState || "정상",
      badgeTone: needsRebalance ? "amber" : badgeTone,
      stateLabel: stateSubLabel,
      benchmarkName,
      benchmarkMDD,
      liveReturnPct,
      actualWeightsText,
      needsRebalance,
      directive,
    };
  }

  // =========================================================================
  // 3. DCA Signal Adapter
  // =========================================================================
  function simulateDcaCycle(ticker, startDateStr, strat) {
    const isUS = !String(ticker).includes(".KS");
    const fxRate = isUS ? 1350 : 1;
    const initialCapital = Number(strat.seedCapital) || 10000000;
    const portions = Math.max(1, Number(strat.portions) || 20);
    const phaseSplitRound = Math.max(1, Number(strat.phaseSplitRound) || 10);
    const firstHalfRule = strat.firstHalfRule || strat.earlyMode || "split";
    const lateMode = strat.lateMode || "cond";
    const lateThresholdPct = Number(strat.lateThresholdPct ?? -10);
    const targetProfitPct = Number(strat.targetProfitPct) || 10;
    const portionSize = initialCapital / portions;

    let cycleRound = 0;
    let sharesHeld = 0;
    let totalInvested = 0;
    let avgCost = 0;
    let isTakeProfitReached = false;

    const candles =
      (global.DCA_PRESETS && global.DCA_PRESETS[ticker] && global.DCA_PRESETS[ticker].candles) || [];
    const cycleCandles = candles.filter((c) => c.date >= startDateStr);

    for (let i = 0; i < cycleCandles.length; i++) {
      const bar = cycleCandles[i];
      const closeP = bar.close;
      const highP = bar.high != null ? bar.high : closeP;

      avgCost = sharesHeld > 0 ? (totalInvested / fxRate) / sharesHeld : 0;
      const targetSellPrice = avgCost > 0 ? avgCost * (1 + targetProfitPct / 100) : 0;
      if (sharesHeld > 0 && targetSellPrice > 0 && highP >= targetSellPrice) {
        isTakeProfitReached = true;
      }

      const fundsLeft = initialCapital - totalInvested;
      const canBuyMore = cycleRound < portions;

      if (canBuyMore && fundsLeft >= portionSize * 0.1) {
        const isFirstHalf = cycleRound < phaseSplitRound;
        let budgetToday = 0;
        let roundsPurchasedToday = 1;

        if (isFirstHalf) {
          if (firstHalfRule === "lump") {
            roundsPurchasedToday = Math.min(phaseSplitRound, portions);
            budgetToday = Math.min(portionSize * roundsPurchasedToday, fundsLeft);
          } else {
            roundsPurchasedToday = 1;
            budgetToday = Math.min(portionSize, fundsLeft);
          }
        } else {
          const targetThresholdPrice = avgCost * (1 + lateThresholdPct / 100);
          const isBelowThreshold = avgCost === 0 || closeP <= targetThresholdPrice;

          if (lateMode === "cond" || lateMode === "below_threshold") {
            if (isBelowThreshold) budgetToday = Math.min(portionSize, fundsLeft);
          } else if (lateMode === "below_threshold_or_half") {
            budgetToday = Math.min(isBelowThreshold ? portionSize : portionSize * 0.5, fundsLeft);
          } else {
            budgetToday = Math.min(portionSize, fundsLeft);
          }
        }

        if (budgetToday > 0 && closeP > 0) {
          const boughtShares = (budgetToday / fxRate) / closeP;
          if (boughtShares > 0) {
            sharesHeld += boughtShares;
            totalInvested += budgetToday;
            cycleRound += roundsPurchasedToday;
            avgCost = (totalInvested / fxRate) / sharesHeld;
          }
        }
      }
    }

    const latestCandle = candles.length ? candles[candles.length - 1] : null;
    return {
      cycleRound,
      portions,
      phaseSplitRound,
      sharesHeld,
      totalInvested,
      avgCost,
      isTakeProfitReached,
      latestCandle,
    };
  }

  async function fetchDcaSignal(cfg) {
    if (!cfg.gasUrl) return { status: "unconfigured" };

    const [json] = await Promise.all([
      fetchJsonWithTimeout(`${cfg.gasUrl}?action=all`),
      global.DCA_PRESETS ? Promise.resolve() : loadExternalScript(cfg.bundleUrl, "ext-dca-bundle"),
    ]);

    const strat = (json && json.activeStrategy) || (json && json.slots && json.slots[0]);
    if (!strat) throw new Error("활성 전략 없음");

    const ticker = strat.ticker || "TQQQ";
    const startDate = extractYMD(strat.startDate) || new Date().toISOString().slice(0, 10);
    const sim = simulateDcaCycle(ticker, startDate, strat);

    const closePrice =
      (sim.latestCandle && sim.latestCandle.close) ||
      (json.latestQuote && json.latestQuote.close) ||
      0;
    const latestDate =
      extractYMD((sim.latestCandle && sim.latestCandle.date) || (json.latestQuote && json.latestQuote.date)) || "-";

    const avgPrice = sim.avgCost > 0 ? sim.avgCost : closePrice;
    const pnlPct = avgPrice > 0 ? ((closePrice - avgPrice) / avgPrice) * 100 : 0;
    const targetProfitPct = Number(strat.targetProfitPct) || 10;
    const targetPrice = avgPrice * (1 + targetProfitPct / 100);
    const targetDelta = closePrice > 0 ? ((targetPrice - closePrice) / closePrice) * 100 : 0;
    const progressPct = Math.min(100, Math.round((sim.cycleRound / sim.portions) * 100));
    const nextRound = sim.cycleRound + 1;

    const isKR = String(ticker).includes(".KS");
    const fmtP = (v) => (isKR ? Math.round(v).toLocaleString() + "원" : "$" + Number(v).toFixed(2));

    let badgeText = "관망";
    let badgeTone = "neutral";
    let hasAction = false;
    let directive = "매수 스킵 · 관망";

    if (pnlPct >= targetProfitPct || sim.isTakeProfitReached) {
      badgeText = "전량 익절";
      badgeTone = "red";
      hasAction = true;
      directive = `목표 달성 · 보유 전량 익절 (${fmtP(targetPrice)})`;
    } else if (sim.cycleRound >= sim.portions) {
      badgeText = "소진 대기";
      badgeTone = "purple";
      hasAction = false;
      directive = `분할 소진 · 목표가 ${fmtP(targetPrice)} 도달 대기`;
    } else if (nextRound <= sim.phaseSplitRound) {
      badgeText = "정량 매수";
      badgeTone = "blue";
      hasAction = true;
      directive = `전반기 ${nextRound}회차 · 1회분 정량 매수`;
    } else {
      const thresholdPrice = avgPrice * (1 + (Number(strat.lateThresholdPct) || 0) / 100);
      if (closePrice <= thresholdPrice) {
        badgeText = "조건 매수";
        badgeTone = "green";
        hasAction = true;
        directive = `후반기 조건 충족 · ${fmtP(thresholdPrice)} 이하 매수`;
      } else {
        badgeText = "매수 스킵";
        badgeTone = "neutral";
        hasAction = false;
        directive = `조건 미달 · 매수 스킵 (기준 ${fmtP(thresholdPrice)})`;
      }
    }

    const slotPrefix = strat.slotId ? `#${strat.slotId}. ` : "";

    return {
      status: "ok",
      hasAction,
      strategyName: `${slotPrefix}${strat.name || ticker}`,
      ticker: shortTicker(ticker),
      isKR,
      startDate,
      latestDate,
      badgeText,
      badgeTone,
      directive,
      cycleRound: sim.cycleRound,
      portions: sim.portions,
      progressPct,
      pnlPct,
      closePrice,
      targetPrice,
      targetDelta,
    };
  }

  // =========================================================================
  // 4. Trend Signal Adapter (3 Cards: 나스닥 / 슨피 / 코스피)
  // =========================================================================
  function trendStatusLabel(st) {
    switch (st) {
      case "BUY": return "신규 매수";
      case "HOLD": return "보유 중";
      case "EXIT": return "이탈 청산";
      case "STOP": return "ATR 손절";
      case "CHANDELIER": return "샹들리에";
      default: return "현금 대기";
    }
  }

  function trendStatusClass(st) {
    switch (st) {
      case "BUY": return "text-blue";
      case "HOLD": return "text-pos";
      case "EXIT":
      case "STOP":
      case "CHANDELIER": return "text-neg";
      default: return "";
    }
  }

  async function fetchTrendSignal(cfg) {
    if (!cfg.gasUrl) return { status: "unconfigured" };

    const loaders = [fetchJsonWithTimeout(`${cfg.gasUrl}?action=get_all`)];
    if (!global.TREND_ETF_DATA) {
      loaders.push(loadExternalScript(cfg.bundleUrl, "ext-trend-bundle"));
    }
    if (!global.TrendEngine) {
      loaders.push(loadExternalScript(cfg.engineUrl, "ext-trend-engine"));
    }

    const [json] = await Promise.all(loaders);
    if (!global.TrendEngine || !global.TREND_ETF_DATA) {
      throw new Error("Trend 엔진 로드 실패");
    }

    const activeSlot = (json && json.activeSlot) || (json && json.slots && json.slots[0]);
    const stratCfg = (activeSlot && activeSlot.config) || global.TrendEngine.getDefaultConfig();
    const slotPrefix = activeSlot && activeSlot.slotId ? `#${activeSlot.slotId}. ` : "";
    const strategyName = `${slotPrefix}${(activeSlot && activeSlot.name) || "추세추종"}`;
    const tfLabel = stratCfg.timeframe === "daily" ? "일봉" : "주봉";

    const dash = global.TrendEngine.getLiveDashboard(global.TREND_ETF_DATA, stratCfg);
    const allSnaps = dash.snapshots || [];
    const enabledSnaps = allSnaps.filter((s) => s.enabled);

    const latestDate = extractYMD(allSnaps.length ? allSnaps[0].latestDate : "") || "-";
    const buySnaps = enabledSnaps.filter((s) => s.status === "BUY");
    const exitSnaps = enabledSnaps.filter((s) => ["EXIT", "STOP", "CHANDELIER"].includes(s.status));
    const holdSnaps = enabledSnaps.filter((s) => s.status === "HOLD");

    const hasAction = buySnaps.length > 0 || exitSnaps.length > 0;
    let badgeText = holdSnaps.length > 0 ? `보유 ${holdSnaps.length}` : "현금 대기";
    let badgeTone = holdSnaps.length > 0 ? "green" : "neutral";
    let directive = "돌파 신호 없음 · 현금 대기";

    if (buySnaps.length > 0 && exitSnaps.length > 0) {
      badgeText = `매수 ${buySnaps.length} · 청산 ${exitSnaps.length}`;
      badgeTone = "amber";
      directive = `매수 ${buySnaps.map((s) => shortTicker(s.execTicker || s.ticker)).join(",")} · 청산 ${exitSnaps.map((s) => shortTicker(s.execTicker || s.ticker)).join(",")}`;
    } else if (exitSnaps.length > 0) {
      badgeText = `청산 ${exitSnaps.length}`;
      badgeTone = "red";
      directive = `추세 청산 · ${exitSnaps.map((s) => shortTicker(s.execTicker || s.ticker)).join(", ")}`;
    } else if (buySnaps.length > 0) {
      badgeText = `신규 매수 ${buySnaps.length}`;
      badgeTone = "blue";
      directive = `신규 돌파 · ${buySnaps.map((s) => shortTicker(s.execTicker || s.ticker)).join(", ")} 매수`;
    } else if (holdSnaps.length > 0) {
      const stops = holdSnaps
        .map((s) => `${shortTicker(s.execTicker || s.ticker)} 손절 ${fmtMarketPrice(s.effectiveStop, s.market)}`)
        .join(" · ");
      directive = `보유 유지 · ${stops}`;
    }

    const journalDates = (Array.isArray(json.journal) ? json.journal : [])
      .map((j) => extractYMD(j.date))
      .filter(Boolean)
      .sort();
    const startDate =
      extractYMD(json && json.investStartDate) ||
      journalDates[0] ||
      extractYMD(activeSlot && activeSlot.updatedAt) ||
      "";

    const assets = allSnaps.map((s) => {
      const label = TREND_SHORT_NAME[s.ticker] || s.name;
      const inPos = Boolean(s.inPos);
      const distPct = Number(s.distToBreakoutPct) || 0;
      const distStr = `${distPct >= 0 ? "+" : ""}${distPct.toFixed(1)}%`;
      const subText = inPos
        ? `${s.unrealizedPct >= 0 ? "+" : ""}${Number(s.unrealizedPct).toFixed(1)}%`
        : `돌파 <span class="pc-only">${fmtMarketPrice(s.donchianHigh, s.market)} (</span>${distStr}<span class="pc-only">)</span>`;
      const subClass = inPos ? (s.unrealizedPct >= 0 ? "text-pos" : "text-neg") : "";
      return {
        label,
        enabled: Boolean(s.enabled),
        statusText: trendStatusLabel(s.status),
        valClass: trendStatusClass(s.status),
        subText,
        subClass,
      };
    });

    return {
      status: "ok",
      hasAction,
      strategyName: `${strategyName} · ${tfLabel}`,
      startDate,
      latestDate,
      badgeText,
      badgeTone,
      directive,
      assets,
    };
  }

  global.SignalHubAdapters = {
    DEFAULT_CONFIG,
    fetchStockSignal,
    fetchAssetSignal,
    fetchDcaSignal,
    fetchTrendSignal,
  };
})(window);
