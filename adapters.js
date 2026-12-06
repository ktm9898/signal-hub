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
    "069500.KS": "KODEX 200",
    "069500": "KODEX 200",
    "122630.KS": "KODEX 레버리지",
    "122630": "KODEX 레버리지",
    "379800.KS": "KODEX 나스닥100",
    "379800": "KODEX 나스닥100",
    "379810.KS": "KODEX S&P500",
    "379810": "KODEX S&P500",
    "448290.KS": "ACE 미배당다우",
    "448290": "ACE 미배당다우",
    "453850.KS": "ACE 미30년국채",
    "453850": "ACE 미30년국채",
    "252670.KS": "KODEX 인버스2X",
    "252670": "KODEX 인버스2X",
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
    "^SOX": "필라델피아반도체",
    "SOXX": "필라델피아반도체",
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

  function extractYMD(raw) {
    if (!raw) return "";
    const s = String(raw).trim();
    if (!s || s === "-") return "";
    // ISO UTC timestamp from Google Sheets -> shift to KST (+9h)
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
    const executionLogs = Array.isArray(allData.executionLogs) ? allData.executionLogs : [];

    // Find the latest screening date across all sheets (not index 0 which can be oldest)
    const allDates = [];
    holdingsStatus.forEach((h) => { const d = extractYMD(h.Date); if (d) allDates.push(d); });
    executionLogs.forEach((l) => { const d = extractYMD(l.Timestamp || l.Date); if (d) allDates.push(d); });
    buyCandidates.forEach((c) => { const d = extractYMD(c.Date); if (d) allDates.push(d); });
    sellSignals.forEach((s) => { const d = extractYMD(s.Date); if (d) allDates.push(d); });
    allDates.sort();
    const latestDate = allDates.length ? allDates[allDates.length - 1] : "-";

    // Filter buy & sell signals strictly to latestDate (today's report)
    let newBuyCount = 0;
    let scaleInCount = 0;
    buyCandidates.forEach((c) => {
      if (latestDate !== "-" && extractYMD(c.Date) !== latestDate) return;
      const stage = String(c.Stage || c.stage || c.Priority || c.priority || "");
      if (stage.includes("관심종목") || stage.includes("진입대기")) return;
      if (stage.includes("물타기")) {
        scaleInCount += 1;
      } else {
        newBuyCount += 1;
      }
    });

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

    // Earliest holding DateAdded as default investment start date
    const holdingDates = userHoldings
      .map((h) => extractYMD(h.DateAdded || h.dateAdded))
      .filter(Boolean)
      .sort();
    const startDate = holdingDates[0] || slotStartDate || "";

    const hasAction = totalBuyCount > 0 || sellCount > 0;
    let badgeText = "신호 없음";
    let badgeTone = "neutral";
    let directive = "오늘 매매 신호 없음 · 기존 보유 유지";

    if (sellCount > 0 && totalBuyCount > 0) {
      badgeText = `매수 ${totalBuyCount} · 매도 ${sellCount}`;
      badgeTone = "amber";
      directive = `오늘 매수 ${totalBuyCount}건 · 매도 ${sellCount}건 확인`;
    } else if (sellCount > 0) {
      badgeText = `매도 ${sellCount}`;
      badgeTone = "red";
      directive = `오늘 매도 신호 ${sellCount}건 확인`;
    } else if (totalBuyCount > 0) {
      badgeText = `매수 ${totalBuyCount}`;
      badgeTone = "blue";
      directive = `오늘 매수 신호 ${totalBuyCount}건 확인`;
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
  // 2. Asset Signal Adapter
  // =========================================================================
  async function fetchAssetSignal(cfg, pin) {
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

    const benchmarkRaw = latest.Benchmark || (activeSlot && activeSlot.benchmark) || "QQQ";
    const benchmarkName = formatBenchmarkName(benchmarkRaw);
    const mddRaw = parseFloat(latest.BenchmarkMDD);
    const benchmarkMDD = isNaN(mddRaw) ? 0 : mddRaw;
    const currentState = String(latest.CurrentState || "정상 운용");
    const targetWeights = parseJsonSafe(latest.TargetWeights, activeSlot ? activeSlot.baseWeights : {});
    const deltaWeights = parseJsonSafe(latest.DeltaWeights, {});

    const weights = Object.entries(targetWeights || {})
      .map(([ticker, w]) => {
        const num = Number(w) || 0;
        const pct = num > 1.0 ? Math.round(num) : Math.round(num * 100);
        const dRaw = Number(deltaWeights[ticker] || 0);
        const deltaPct = Math.abs(dRaw) > 1.0 ? Math.round(dRaw) : Math.round(dRaw * 100);
        return { ticker, label: shortTicker(ticker), pct, deltaPct };
      })
      .filter((x) => x.pct > 0 || Math.abs(x.deltaPct) >= 1)
      .sort((a, b) => b.pct - a.pct);

    const deltaItems = weights.filter((w) => Math.abs(w.deltaPct) >= 1);
    const needsRebalance = deltaItems.length > 0;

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

    const startDate = extractYMD(allData.rebalanceDate || (slotsData && slotsData.rebalanceDate));
    const latestDate = extractYMD(latest.Date || latest.UpdatedAt) || "-";

    const directive = needsRebalance
      ? `리밸런싱 필요 · ${deltaItems.map((d) => `${d.label} ${d.deltaPct > 0 ? "+" : ""}${d.deltaPct}%`).join(" / ")}`
      : "리밸런싱 없음 · 현재 비중 유지";

    return {
      status: "ok",
      hasAction: needsRebalance,
      strategyName,
      startDate,
      latestDate,
      badgeText: needsRebalance ? "리밸런싱" : shortState || "정상",
      badgeTone: needsRebalance ? "amber" : badgeTone,
      stateLabel: shortState || "정상",
      benchmarkName,
      benchmarkMDD,
      needsRebalance,
      weights,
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
  // 4. Trend Signal Adapter
  // =========================================================================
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
    const enabledSnaps = (dash.snapshots || []).filter((s) => s.enabled);
    const snaps = enabledSnaps.length ? enabledSnaps : dash.snapshots || [];

    const latestDate = extractYMD(snaps.length ? snaps[0].latestDate : "") || "-";
    const buySnaps = snaps.filter((s) => s.status === "BUY");
    const exitSnaps = snaps.filter((s) => ["EXIT", "STOP", "CHANDELIER"].includes(s.status));
    const holdSnaps = snaps.filter((s) => s.status === "HOLD");
    const posSnaps = snaps.filter((s) => s.inPos || s.status === "BUY");

    let investedWeight = 0;
    posSnaps.forEach((s) => {
      const w = (stratCfg.assets && stratCfg.assets[s.ticker] && Number(stratCfg.assets[s.ticker].weight)) || 0;
      investedWeight += w;
    });
    investedWeight = Math.min(100, Math.round(investedWeight));
    const cashWeight = Math.max(0, 100 - investedWeight);

    // Pick key 3rd KPI metric: holding return if in position, else closest breakout distance
    let kpi3Label = "돌파까지";
    let kpi3Value = "-";
    let kpi3Sub = "-";
    let kpi3Tone = "";

    if (posSnaps.length > 0) {
      const avgU = posSnaps.reduce((acc, s) => acc + (Number(s.unrealizedPct) || 0), 0) / posSnaps.length;
      kpi3Label = "보유 수익률";
      kpi3Value = `${avgU >= 0 ? "+" : ""}${avgU.toFixed(1)}%`;
      kpi3Sub = posSnaps.map((s) => shortTicker(s.execTicker || s.ticker)).join(" · ");
      kpi3Tone = avgU >= 0 ? "pos" : "neg";
    } else if (snaps.length > 0) {
      const sorted = [...snaps].sort((a, b) => Math.abs(a.distToBreakoutPct) - Math.abs(b.distToBreakoutPct));
      const top = sorted[0];
      kpi3Label = "돌파까지";
      kpi3Value = `${top.distToBreakoutPct >= 0 ? "+" : ""}${Number(top.distToBreakoutPct).toFixed(1)}%`;
      kpi3Sub = `${top.name} (${shortTicker(top.execTicker || top.ticker)})`;
    }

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
      directive = `추세 이탈/손절 · ${exitSnaps.map((s) => shortTicker(s.execTicker || s.ticker)).join(", ")} 청산`;
    } else if (buySnaps.length > 0) {
      badgeText = `신규 매수 ${buySnaps.length}`;
      badgeTone = "blue";
      directive = `신규 돌파 · ${buySnaps.map((s) => shortTicker(s.execTicker || s.ticker)).join(", ")} 매수`;
    } else if (holdSnaps.length > 0) {
      directive = `추세 보유 유지 · ${holdSnaps.map((s) => shortTicker(s.execTicker || s.ticker)).join(", ")}`;
    }

    // Default startDate from journal earliest entry or activeSlot.updatedAt
    const journalDates = (Array.isArray(json.journal) ? json.journal : [])
      .map((j) => extractYMD(j.date))
      .filter(Boolean)
      .sort();
    const startDate = journalDates[0] || extractYMD(activeSlot && activeSlot.updatedAt) || "";

    const primaryNames = snaps.map((s) => shortTicker(s.execTicker || s.ticker)).join(" · ");

    return {
      status: "ok",
      hasAction,
      strategyName: `${strategyName} · ${tfLabel}`,
      startDate,
      latestDate,
      badgeText,
      badgeTone,
      directive,
      posCount: posSnaps.length,
      totalCount: snaps.length,
      primaryNames,
      investedWeight,
      cashWeight,
      kpi3Label,
      kpi3Value,
      kpi3Sub,
      kpi3Tone,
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
