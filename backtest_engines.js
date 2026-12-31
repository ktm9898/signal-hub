/**
 * Signal Hub - Portfolio Combination Backtest Engines
 * Runs each app's active strategy (fetched live from GAS) inside Signal Hub
 * without modifying any of the 4 source apps, then combines their daily equity curves.
 */
(function (global) {
  "use strict";

  const STOCK_BASE = "https://ktm9898.github.io/stock-signal";
  const ASSET_BASE = "https://ktm9898.github.io/asset-signal";
  const DCA_BASE = "https://ktm9898.github.io/dca-signal";
  const TREND_BASE = "https://ktm9898.github.io/trend-signal";

  const STRATEGY_META = {
    stock: { key: "stock", label: "Stock", fullLabel: "Stock Signal", color: "#2563eb" },
    asset: { key: "asset", label: "Asset", fullLabel: "Asset Signal", color: "#4f46e5" },
    dca: { key: "dca", label: "DCA", fullLabel: "DCA Signal", color: "#7c3aed" },
    trend: { key: "trend", label: "Trend", fullLabel: "Trend Signal", color: "#0d9488" },
  };

  // In-memory data caches so re-running with different periods/weights is instant
  const _cache = {
    etfHistory: null,
    stocks350: null,
    constituentHistory: null,
    stockChunks: {},        // chunkKey -> preloaded_data object
    removedStockChunks: {}, // removedKey -> preloaded_data object
    lgbmLoaded: false,
  };

  function fmtKrwShort(won) {
    const abs = Math.abs(won || 0);
    if (abs >= 100000000) {
      const eok = won / 100000000;
      return `${Number.isInteger(eok) ? eok : eok.toFixed(1)}억`;
    }
    return `${Math.round(won / 10000).toLocaleString()}만`;
  }

  function calcYearlyProfitFromEquity(entries, initialCapital) {
    const byYear = {};
    if (!entries || !entries.length) return byYear;
    const yearLast = new Map();
    for (let i = 0; i < entries.length; i++) {
      const y = String(entries[i].date).slice(0, 4);
      yearLast.set(y, entries[i].equity);
    }
    const years = Array.from(yearLast.keys()).sort();
    let prevEq = initialCapital;
    years.forEach((y) => {
      const endEq = yearLast.get(y);
      byYear[y] = Math.round(endEq - prevEq);
      prevEq = endEq;
    });
    return byYear;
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
    if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    return "";
  }

  function loadScriptOnce(url, id) {
    return new Promise((resolve, reject) => {
      if (typeof document === "undefined") {
        reject(new Error("document unavailable"));
        return;
      }
      const existing = document.getElementById(id);
      if (existing && existing.dataset && existing.dataset.loaded === "1") {
        resolve();
        return;
      }
      if (existing) existing.remove();
      const s = document.createElement("script");
      s.id = id;
      s.src = `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`;
      s.async = true;
      s.onload = () => {
        if (s.dataset) s.dataset.loaded = "1";
        resolve();
      };
      s.onerror = () => reject(new Error(`스크립트 로드 실패: ${url}`));
      document.head.appendChild(s);
    });
  }

  async function fetchJson(url, timeoutMs = 45000) {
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
  // 0. Load Active Strategy Configurations from GAS (Read-Only)
  // =========================================================================
  async function loadActiveStrategies(pin) {
    const cfg = global.SignalHubAdapters.DEFAULT_CONFIG;
    const pinQ = pin ? `&pin=${encodeURIComponent(pin)}` : "";

    const loadStock = async () => {
      try {
        const slotsData = await fetchJson(`${cfg.stock.gasUrl}?action=get_strategy_slots${pinQ}`, 15000);
        if (slotsData && slotsData.pinRequired && (slotsData.status === "error" || slotsData.success === false)) {
          return { status: "pin_required", message: "PIN 필요" };
        }
        const slots = Array.isArray(slotsData && slotsData.slots) ? slotsData.slots : [];
        const active =
          slots.find((s) => s.isActive) ||
          slots.find((s) => String(s.id) === String(slotsData && slotsData.activeSlotId)) ||
          slots.find((s) => !s.isEmpty);
        if (!active) return { status: "error", message: "활성 전략 없음" };
        return {
          status: "ok",
          name: active.name ? `#${active.id}. ${active.name}` : `전략 #${active.id}`,
          config: active,
        };
      } catch (e) {
        return { status: "error", message: e.message };
      }
    };

    const loadAsset = async () => {
      try {
        const slotsData = await fetchJson(`${cfg.asset.gasUrl}?action=get_strategy_slots${pinQ}`, 15000);
        if (slotsData && slotsData.pinRequired && (slotsData.status === "error" || slotsData.success === false)) {
          return { status: "pin_required", message: "PIN 필요" };
        }
        const slots = Array.isArray(slotsData && slotsData.slots) ? slotsData.slots : [];
        const active =
          slots.find((s) => s.isActive) ||
          slots.find((s) => String(s.id) === String(slotsData && slotsData.activeSlotId)) ||
          slots[0];
        if (!active) return { status: "error", message: "활성 전략 없음" };
        return {
          status: "ok",
          name: active.name ? `#${active.id}. ${active.name}` : `자산배분 #${active.id}`,
          config: active,
        };
      } catch (e) {
        return { status: "error", message: e.message };
      }
    };

    const loadDca = async () => {
      try {
        const json = await fetchJson(`${cfg.dca.gasUrl}?action=all`, 15000);
        const strat = (json && json.activeStrategy) || (json && json.slots && json.slots[0]);
        if (!strat) return { status: "error", message: "활성 전략 없음" };
        const prefix = strat.slotId ? `#${strat.slotId}. ` : "";
        return {
          status: "ok",
          name: `${prefix}${strat.name || strat.ticker || "DCA"}`,
          config: strat,
        };
      } catch (e) {
        return { status: "error", message: e.message };
      }
    };

    const loadTrend = async () => {
      try {
        const json = await fetchJson(`${cfg.trend.gasUrl}?action=get_all`, 15000);
        const activeSlot = (json && json.activeSlot) || (json && json.slots && json.slots[0]);
        const prefix = activeSlot && activeSlot.slotId ? `#${activeSlot.slotId}. ` : "";
        return {
          status: "ok",
          name: `${prefix}${(activeSlot && activeSlot.name) || "추세추종"}`,
          config: (activeSlot && activeSlot.config) || null,
        };
      } catch (e) {
        return { status: "error", message: e.message };
      }
    };

    const [stock, asset, dca, trend] = await Promise.all([
      loadStock(),
      loadAsset(),
      loadDca(),
      loadTrend(),
    ]);

    return { stock, asset, dca, trend };
  }

  // =========================================================================
  // 1. Trend Signal Backtest (Reuses TrendEngine.runPortfolioBacktest directly)
  // =========================================================================
  async function runTrendBacktest(activeInfo, startDate, endDate, onProgress) {
    if (onProgress) onProgress("Trend 데이터 로드 중...");
    const loaders = [];
    if (!global.TREND_ETF_DATA) {
      loaders.push(loadScriptOnce(`${TREND_BASE}/data_bundle.js`, "ext-trend-bundle"));
    }
    if (!global.TrendEngine) {
      loaders.push(loadScriptOnce(`${TREND_BASE}/trend_engine.js`, "ext-trend-engine"));
    }
    if (loaders.length) await Promise.all(loaders);

    if (!global.TrendEngine || !global.TREND_ETF_DATA) {
      throw new Error("Trend 엔진 로드 실패");
    }

    const stratCfg = activeInfo.config || global.TrendEngine.getDefaultConfig();
    const res = global.TrendEngine.runPortfolioBacktest(global.TREND_ETF_DATA, stratCfg, {
      mode: "custom",
      startDate,
      endDate,
    });

    if (!res || res.error) {
      throw new Error((res && res.error) || "Trend 백테스트 실패");
    }

    const rawCurve = res.equityCurve || [];
    if (rawCurve.length < 2) throw new Error("Trend 유효 데이터 부족");

    const baseVal = Number(rawCurve[0].equity ?? rawCurve[0].value ?? 100);
    const initialCapital = Math.max(100000, Number(stratCfg.initialCapital) || 100000000);
    const eqEntries = rawCurve.map((pt) => {
      const v = Number(pt.equity ?? pt.value ?? baseVal);
      return { date: pt.date, equity: v };
    });
    const curve = eqEntries.map((pt) => ({
      date: pt.date,
      nav: baseVal > 0 ? (pt.equity / baseVal) * 100.0 : 100.0,
    }));
    const yearlyProfit = calcYearlyProfitFromEquity(eqEntries, baseVal);

    return {
      key: "trend",
      label: STRATEGY_META.trend.label,
      fullLabel: STRATEGY_META.trend.fullLabel,
      color: STRATEGY_META.trend.color,
      strategyName: activeInfo.name,
      capitalLabel: `시드 ${fmtKrwShort(initialCapital)}`,
      startDate: curve[0].date,
      endDate: curve[curve.length - 1].date,
      yearlyProfit,
      curve,
    };
  }

  // =========================================================================
  // 2. DCA Signal Backtest (Multi-cycle engine matching dca-signal/backtest.html)
  // =========================================================================
  async function runDcaBacktest(activeInfo, startDate, endDate, onProgress) {
    if (onProgress) onProgress("DCA 데이터 로드 중...");
    if (!global.DCA_PRESETS) {
      await loadScriptOnce(`${DCA_BASE}/data_bundle.js`, "ext-dca-bundle");
    }
    if (!global.DCA_PRESETS) throw new Error("DCA 데이터 로드 실패");

    const strat = activeInfo.config || {};
    const ticker = strat.ticker || "TQQQ";
    const preset = global.DCA_PRESETS[ticker];
    if (!preset || !Array.isArray(preset.candles) || !preset.candles.length) {
      throw new Error(`DCA 티커(${ticker}) 데이터 없음`);
    }

    const filteredCandles = preset.candles.filter((c) => c.date >= startDate && c.date <= endDate);
    if (filteredCandles.length < 2) throw new Error("DCA 선택 기간 데이터 부족");

    const initialCapital = Math.max(100000, Number(strat.seedCapital) || 10000000);
    const portions = Math.max(1, Number(strat.portions) || 20);
    const phaseSplitRound = Math.max(1, Number(strat.phaseSplitRound) || 10);
    const firstHalfRule = strat.firstHalfRule || strat.earlyMode || "split";
    const rawLate = strat.secondHalfRule || strat.lateMode || "below_threshold";
    const secondHalfRule = rawLate === "cond" ? "below_threshold" : rawLate;
    const thresholdPct = Number(strat.secondHalfThresholdPct ?? strat.lateThresholdPct ?? -10);
    const targetProfitPct = Number(strat.targetProfitPct) || 10;
    const stopLossPct = Number(strat.stopLossPct) || 0;
    const feePct = (Number(strat.feePct ?? 0.25)) / 100.0;
    const slippagePct = (Number(strat.slippagePct ?? 0.1)) / 100.0;
    const reinvestProfit = strat.reinvestProfit !== false;

    const isUS = !String(ticker).includes(".KS");
    const fxRate = isUS ? 1350 : 1;

    let currentCapitalPool = initialCapital;
    let cycleBaseCapital = initialCapital;
    let cycleRound = 0;
    let sharesHeld = 0.0;
    let totalInvested = 0.0;
    let avgCost = 0.0;
    let realizedPnlTotal = 0.0;

    const curve = [];

    for (let idx = 0; idx < filteredCandles.length; idx++) {
      const bar = filteredCandles[idx];
      const date = bar.date;
      const openP = bar.open != null ? bar.open : bar.close;
      const highP = bar.high != null ? bar.high : bar.close;
      const closeP = bar.close;

      avgCost = sharesHeld > 0 ? (totalInvested / fxRate) / sharesHeld : 0.0;

      // 1. Take Profit
      const targetSellPrice = avgCost > 0 ? avgCost * (1.0 + targetProfitPct / 100.0) : 0.0;
      let isTakeProfit = false;
      if (sharesHeld > 0 && targetSellPrice > 0 && highP >= targetSellPrice) {
        isTakeProfit = true;
        const executedP = openP >= targetSellPrice ? openP : targetSellPrice;
        const exitPrice = executedP * (1.0 - slippagePct);
        const grossRevenue = sharesHeld * exitPrice * fxRate;
        const netRevenue = grossRevenue * (1.0 - feePct);
        const netProfit = netRevenue - totalInvested;
        realizedPnlTotal += netProfit;
        if (reinvestProfit) {
          currentCapitalPool += netProfit;
          cycleBaseCapital = currentCapitalPool;
        }
        cycleRound = 0;
        sharesHeld = 0.0;
        totalInvested = 0.0;
        avgCost = 0.0;
      }

      // 1-B. Stop Loss (when all portions exhausted)
      let isStopLoss = false;
      if (!isTakeProfit && stopLossPct < 0 && sharesHeld > 0 && cycleRound >= portions) {
        const stopLossPrice = avgCost * (1.0 + stopLossPct / 100.0);
        if (closeP <= stopLossPrice) {
          isStopLoss = true;
          const stopExitPrice = closeP * (1.0 - slippagePct);
          const grossRevenue = sharesHeld * stopExitPrice * fxRate;
          const netRevenue = grossRevenue * (1.0 - feePct);
          const netProfit = netRevenue - totalInvested;
          realizedPnlTotal += netProfit;
          if (reinvestProfit) {
            currentCapitalPool = Math.max(0, currentCapitalPool + netProfit);
            cycleBaseCapital = currentCapitalPool;
          }
          cycleRound = 0;
          sharesHeld = 0.0;
          totalInvested = 0.0;
          avgCost = 0.0;
        }
      }

      // 2. Daily Buy
      const portionSize = cycleBaseCapital / portions;
      const fundsLeft = cycleBaseCapital - totalInvested;
      const canBuyMore = cycleRound < portions;

      if (!isTakeProfit && !isStopLoss && canBuyMore && fundsLeft >= portionSize * 0.1) {
        const isFirstHalf = cycleRound < phaseSplitRound;
        let budgetToday = 0.0;
        let roundsPurchasedToday = 1;
        const orderFillPrice = closeP * (1.0 + slippagePct);

        if (isFirstHalf) {
          if (firstHalfRule === "lump") {
            roundsPurchasedToday = Math.min(phaseSplitRound, portions);
            budgetToday = Math.min(portionSize * roundsPurchasedToday, fundsLeft);
          } else {
            roundsPurchasedToday = 1;
            budgetToday = Math.min(portionSize, fundsLeft);
          }
        } else {
          const targetThresholdPrice = avgCost * (1.0 + thresholdPct / 100.0);
          const isBelowThreshold = avgCost === 0 || closeP <= targetThresholdPrice;
          if (secondHalfRule === "below_threshold") {
            if (isBelowThreshold) budgetToday = Math.min(portionSize, fundsLeft);
          } else if (secondHalfRule === "below_threshold_or_half") {
            budgetToday = Math.min(isBelowThreshold ? portionSize : portionSize * 0.5, fundsLeft);
          } else {
            budgetToday = Math.min(portionSize, fundsLeft);
          }
        }

        if (budgetToday > 0 && orderFillPrice > 0) {
          const boughtShares = ((budgetToday / fxRate) * (1.0 - feePct)) / orderFillPrice;
          if (boughtShares > 0) {
            sharesHeld += boughtShares;
            totalInvested += budgetToday;
            cycleRound += roundsPurchasedToday;
            avgCost = (totalInvested / fxRate) / sharesHeld;
          }
        }
      }

      // 3. Daily Mark-to-Market
      const currentSharesVal = sharesHeld * closeP * fxRate;
      const cashInHand = reinvestProfit
        ? (currentCapitalPool - totalInvested)
        : (currentCapitalPool - totalInvested) + realizedPnlTotal;
      const totalEquity = cashInHand + currentSharesVal;

      curve.push({
        date,
        nav: (totalEquity / initialCapital) * 100.0,
        equity: totalEquity,
      });
    }

    const yearlyProfit = calcYearlyProfitFromEquity(curve, initialCapital);

    return {
      key: "dca",
      label: STRATEGY_META.dca.label,
      fullLabel: STRATEGY_META.dca.fullLabel,
      color: STRATEGY_META.dca.color,
      strategyName: activeInfo.name,
      capitalLabel: `시드 ${fmtKrwShort(initialCapital)}`,
      startDate: curve[0].date,
      endDate: curve[curve.length - 1].date,
      yearlyProfit,
      curve: curve.map((c) => ({ date: c.date, nav: c.nav })),
    };
  }

  // =========================================================================
  // 3. Asset Signal Backtest (Exact engine from asset-signal / adapters.js)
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

  async function runAssetBacktest(activeInfo, startDate, endDate, onProgress) {
    if (onProgress) onProgress("Asset 데이터 로드 중...");
    if (!_cache.etfHistory) {
      _cache.etfHistory = await fetchJson(`${ASSET_BASE}/data/etf_history.json?t=${Date.now()}`, 25000);
    }
    const ds = _cache.etfHistory;
    const activeStrat = activeInfo.config;
    if (!activeStrat || !ds || !ds.dates || !ds.universe) {
      throw new Error("Asset 데이터 또는 활성 전략 없음");
    }

    const allDates = ds.dates;
    let sIdx = allDates.findIndex((d) => d >= startDate);
    if (sIdx === -1) throw new Error("Asset 선택 기간 데이터 부족");
    let eIdx = allDates.length - 1;
    for (let i = allDates.length - 1; i >= sIdx; i--) {
      if (allDates[i] <= endDate) {
        eIdx = i;
        break;
      }
    }
    if (eIdx - sIdx < 1) throw new Error("Asset 선택 기간 데이터 부족");

    const dates = allDates.slice(sIdx, eIdx + 1);
    const numDays = dates.length;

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
      if (asset && asset.adjClose && asset.adjClose.length > 0) prices[t] = asset.adjClose.slice(sIdx, eIdx + 1);
      else if (asset && asset.close && asset.close.length > 0) prices[t] = asset.close.slice(sIdx, eIdx + 1);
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
    let pendingRebalance = null;

    const curve = [];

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
            dropEntryPeak = currentBMPeak;
          } else if (gainPct > 0) {
            const curGain = ((currentNAV - lastRebalanceNAV) / lastRebalanceNAV) * 100;
            if (curGain >= gainPct) {
              targetWeights = normBase;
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
          } else if (currentStageIdx > 0) {
            if (currentBM_DD >= stages[currentStageIdx - 1].threshold) {
              nextStageIdx = currentStageIdx - 1;
              targetWeights = normalizeWeights(stages[nextStageIdx].weights);
            }
          } else {
            const gainFromPeak = dropEntryPeak > 0 ? ((currentP - dropEntryPeak) / dropEntryPeak) * 100 : currentBM_DD;
            if (gainFromPeak >= baseRecPct) {
              nextStageIdx = -1;
              targetWeights = normBase;
              dropEntryPeak = 0;
            }
          }
        }
      } else if (gainPct > 0) {
        const curGain = ((currentNAV - lastRebalanceNAV) / lastRebalanceNAV) * 100;
        if (curGain >= gainPct) {
          targetWeights = normBase;
          nextStageIdx = -1;
        }
      }

      if (targetWeights) {
        pendingRebalance = { targetWeights, nextStageIdx };
      }

      curve.push({
        date: dates[day],
        nav: (currentNAV / initialCapital) * 100.0,
        equity: currentNAV,
      });
    }

    const baseNav = curve[0].nav || 100;
    const normCurve = curve.map((c) => ({ date: c.date, nav: (c.nav / baseNav) * 100.0 }));
    const yearlyProfit = calcYearlyProfitFromEquity(curve, curve[0].equity || initialCapital);

    return {
      key: "asset",
      label: STRATEGY_META.asset.label,
      fullLabel: STRATEGY_META.asset.fullLabel,
      color: STRATEGY_META.asset.color,
      strategyName: activeInfo.name,
      capitalLabel: `시드 ${fmtKrwShort(initialCapital)}`,
      startDate: normCurve[0].date,
      endDate: normCurve[normCurve.length - 1].date,
      yearlyProfit,
      curve: normCurve,
    };
  }

  // =========================================================================
  // 4. Stock Signal Backtest (Exact rule + Mode B daily NAV engine)
  // =========================================================================
  function normalizeStockRow(r) {
    if (!r) return null;
    if (Array.isArray(r)) {
      return {
        date: r[0],
        open: r[1],
        high: r[2],
        low: r[3],
        close: r[4],
        volume: r[5],
        adx: r[6],
        plus_di: r[7],
        minus_di: r[8],
        rsi: r[9],
        bb_pct: r[10],
        b_band_pct: r[10],
        macd: r[11],
        stoch_k: r[12],
        disparity20: r[13],
        volume_ratio: r[14],
      };
    }
    return r;
  }

  function ensureStockIndicators(rawRows) {
    if (!rawRows || rawRows.length === 0) return [];
    const rows = rawRows.map(normalizeStockRow);
    let macdSignal = null;
    const kMacd = 2 / 10;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.bb_pct === undefined && r.b_band_pct !== undefined) r.bb_pct = r.b_band_pct;
      if (r.b_band_pct === undefined && r.bb_pct !== undefined) r.b_band_pct = r.bb_pct;

      if (r.macd !== undefined && r.macd !== null) {
        if (r.macd_signal === undefined || r.macd_signal === null) {
          macdSignal = macdSignal === null ? r.macd : (r.macd * kMacd + macdSignal * (1 - kMacd));
          r.macd_signal = macdSignal;
        }
        if (r.macd_osc === undefined || r.macd_osc === null) {
          r.macd_osc = r.macd - r.macd_signal;
        }
      }

      if (r.stoch_d === undefined || r.stoch_d === null) {
        if (r.stoch_k !== undefined && r.stoch_k !== null) {
          let sum = 0, cnt = 0;
          for (let j = Math.max(0, i - 2); j <= i; j++) {
            if (rows[j].stoch_k !== undefined && rows[j].stoch_k !== null) {
              sum += rows[j].stoch_k;
              cnt++;
            }
          }
          r.stoch_d = cnt > 0 ? sum / cnt : r.stoch_k;
        }
      }
    }
    return rows;
  }

  function normalizeRulesToGroups(rules, type) {
    if (!rules || !Array.isArray(rules) || rules.length === 0) return [];
    if (rules[0] && Array.isArray(rules[0].rules)) {
      return rules.map((g, idx) => ({
        id: g.id || `${type}_g_${idx + 1}`,
        rules: Array.isArray(g.rules) ? g.rules : [],
      }));
    }
    if (rules[0] && rules[0].indicator) {
      return [{ id: `${type}_g_1`, rules }];
    }
    return [];
  }

  function getStockRawInd(ind, row, prevRow) {
    if (!row) return 0;
    if (ind === "bb_pct" || ind === "b_band_pct") return row.bb_pct !== undefined ? row.bb_pct : row.b_band_pct;
    if (ind === "macd_osc") return row.macd_osc !== undefined ? row.macd_osc : (prevRow ? row.macd - prevRow.macd : 0);
    if (ind === "stoch_d") return row.stoch_d !== undefined ? row.stoch_d : (prevRow ? row.stoch_k * 0.6 + prevRow.stoch_k * 0.4 : row.stoch_k);
    return row[ind];
  }

  function checkStockRule(rule, row, prevRow, extraCtx) {
    if (rule.indicator === "return_rate" || rule.indicator === "returnRate" || rule.indicator === "return_pct") {
      const avgP = (extraCtx && extraCtx.avgPrice > 0) ? extraCtx.avgPrice : ((extraCtx && extraCtx.buyPrice > 0) ? extraCtx.buyPrice : 0);
      if (!avgP || avgP <= 0) return true;
      const currP = Number(row.close || 0);
      const returnRate = ((currP - avgP) / avgP) * 100.0;
      const rv = Number(rule.value ?? 0);
      if (rule.condition_type === "gte_value") return returnRate >= rv;
      if (rule.condition_type === "lte_value") return returnRate <= rv;
      if (rule.condition_type === "gt_value") return returnRate > rv;
      if (rule.condition_type === "lt_value") return returnRate < rv;
      return false;
    }

    const rawVal = getStockRawInd(rule.indicator, row, prevRow);
    if (rawVal === undefined || rawVal === null || isNaN(rawVal)) return false;

    const val = Number(rawVal);
    const rv = Number(rule.value ?? 0);
    const type = rule.condition_type;

    if (type === "gte_value") return val >= rv;
    if (type === "lte_value") return val <= rv;
    if (type === "gt_value") return val > rv;
    if (type === "lt_value") return val < rv;

    if (type === "cross_below_indicator") {
      const targetVal = Number(getStockRawInd(rule.target_indicator, row, prevRow));
      if (isNaN(targetVal)) return false;
      const prevVal = prevRow ? Number(getStockRawInd(rule.indicator, prevRow, null)) : val;
      const prevTarget = prevRow ? Number(getStockRawInd(rule.target_indicator, prevRow, null)) : targetVal;
      return prevVal > prevTarget && val <= targetVal;
    }
    if (type === "cross_above_indicator") {
      const targetVal = Number(getStockRawInd(rule.target_indicator, row, prevRow));
      if (isNaN(targetVal)) return false;
      const prevVal = prevRow ? Number(getStockRawInd(rule.indicator, prevRow, null)) : val;
      const prevTarget = prevRow ? Number(getStockRawInd(rule.target_indicator, prevRow, null)) : targetVal;
      return prevVal < prevTarget && val >= targetVal;
    }
    if (type === "turn_down") {
      const prevVal = prevRow ? Number(getStockRawInd(rule.indicator, prevRow, null)) : val;
      return val < prevVal;
    }
    if (type === "turn_up") {
      const prevVal = prevRow ? Number(getStockRawInd(rule.indicator, prevRow, null)) : val;
      return val > prevVal;
    }
    return false;
  }

  function requiredStockChunks(startDate, endDate) {
    const sYear = parseInt(String(startDate).slice(0, 4), 10) || 2021;
    const eYear = parseInt(String(endDate).slice(0, 4), 10) || 2026;
    const list = [];
    if (sYear <= 2020 && eYear >= 2016) list.push({ key: "2016_2020", file: "history_2016_2020.json", label: "2016~2020" });
    if (sYear <= 2025 && eYear >= 2021) list.push({ key: "2021_2025", file: "history_2021_2025.json", label: "2021~2025" });
    if (eYear >= 2026) list.push({ key: "2026_current", file: "history_2026_current.json", label: "2026" });
    return list;
  }

  function requiredRemovedStockChunks(startDate, endDate) {
    const sYear = parseInt(String(startDate).slice(0, 4), 10) || 2021;
    const eYear = parseInt(String(endDate).slice(0, 4), 10) || 2026;
    const list = [];
    if (sYear <= 2020 && eYear >= 2016) list.push({ key: "2016_2020", file: "history_removed_2016_2020.json", label: "편출 2016~2020" });
    if (eYear >= 2021) list.push({ key: "2021_2026", file: "history_removed_2021_2026.json", label: "편출 2021~2026" });
    return list;
  }

  function isConstituentOnDate(hist, ticker, dateStr) {
    if (!hist || !hist.intervals) return true;
    const intervals = hist.intervals[ticker];
    if (!intervals || intervals.length === 0) return false;
    for (let i = 0; i < intervals.length; i++) {
      const s = intervals[i][0];
      const e = intervals[i][1];
      if (dateStr >= s && (e === null || e === undefined || dateStr < e)) return true;
    }
    return false;
  }

  async function runStockBacktest(activeInfo, startDate, endDate, onProgress) {
    const slot = activeInfo.config;
    if (!slot || !slot.buyRules || !slot.buyRules.length) {
      throw new Error("Stock 활성 전략 매수 규칙 없음");
    }

    if (!_cache.stocks350) {
      if (onProgress) onProgress("Stock 종목 목록 로드 중...");
      _cache.stocks350 = await fetchJson(`${STOCK_BASE}/data/stocks_350.json`, 20000);
    }

    if (!_cache.constituentHistory) {
      try {
        if (onProgress) onProgress("Stock 편입·편출 이력 로드 중...");
        _cache.constituentHistory = await fetchJson(`${STOCK_BASE}/data/constituent_history.json`, 20000);
      } catch (e) {
        console.warn("constituent_history.json load warning:", e);
      }
    }

    const needsAi =
      String(slot.priorityIndicator || "").toLowerCase().includes("ai") ||
      (slot.cutoffScore !== null && slot.cutoffScore !== undefined && slot.cutoffScore !== "");
    if (needsAi && !_cache.lgbmLoaded && typeof global.LGBMMetaModel === "undefined") {
      try {
        if (onProgress) onProgress("Stock AI 모델 로드 중...");
        await loadScriptOnce(`${STOCK_BASE}/data/meta_lgbm_runtime.js`, "ext-stock-lgbm");
        _cache.lgbmLoaded = true;
      } catch (e) {
        console.warn("LGBM runtime load warning:", e);
      }
    }

    const chunks = requiredStockChunks(startDate, endDate);
    if (!chunks.length) throw new Error("Stock 지원 기간(2016~현재) 외 구간");

    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      if (!_cache.stockChunks[ch.key]) {
        if (onProgress) onProgress(`Stock 시세 로드 중 (${ch.label})...`);
        const json = await fetchJson(`${STOCK_BASE}/data/${ch.file}`, 90000);
        _cache.stockChunks[ch.key] = json.preloaded_data || {};
      }
    }

    const pitEnabled = Boolean(_cache.constituentHistory && _cache.constituentHistory.intervals);
    const removedChunks = pitEnabled ? requiredRemovedStockChunks(startDate, endDate) : [];
    for (let i = 0; i < removedChunks.length; i++) {
      const rch = removedChunks[i];
      if (!_cache.removedStockChunks[rch.key]) {
        try {
          if (onProgress) onProgress(`Stock ${rch.label} 로드 중...`);
          const json = await fetchJson(`${STOCK_BASE}/data/${rch.file}`, 90000);
          _cache.removedStockChunks[rch.key] = json.preloaded_data || {};
        } catch (e) {
          console.warn(`Removed chunk ${rch.key} load warning:`, e);
        }
      }
    }

    if (onProgress) onProgress("Stock 시뮬레이션 계산 중...");

    // Merge required current + removed chunks per ticker (PIT)
    const mergedData = {};
    const tickerSet = new Set();
    chunks.forEach((ch) => {
      Object.keys(_cache.stockChunks[ch.key]).forEach((tk) => tickerSet.add(tk));
    });
    tickerSet.forEach((tk) => {
      let arr = [];
      chunks.forEach((ch) => {
        const part = _cache.stockChunks[ch.key][tk];
        if (part && part.length) arr = arr.concat(part);
      });
      if (arr.length) mergedData[tk] = arr;
    });

    if (pitEnabled) {
      const removedTickerSet = new Set();
      removedChunks.forEach((rch) => {
        const d = _cache.removedStockChunks[rch.key];
        if (d) Object.keys(d).forEach((tk) => { if (!mergedData[tk]) removedTickerSet.add(tk); });
      });
      removedTickerSet.forEach((tk) => {
        let arr = [];
        removedChunks.forEach((rch) => {
          const d = _cache.removedStockChunks[rch.key];
          const part = d && d[tk];
          if (part && part.length) arr = arr.concat(part);
        });
        if (arr.length) mergedData[tk] = arr;
      });
    }

    const stocksMetaMap = {};
    (_cache.stocks350 || []).forEach((s) => {
      stocksMetaMap[s.ticker] = s;
    });

    const market = slot.market || "ALL";
    const feeRate = 0.0025;
    const stopLoss = slot.stopLoss;
    const takeProfit = slot.takeProfit;
    const tradeAmount = Number(slot.tradeAmount) || 1000000;
    const scaleDropVal = (slot.scaleInDrop !== null && slot.scaleInDrop !== undefined && slot.scaleInDrop !== "")
      ? Math.abs(parseFloat(slot.scaleInDrop))
      : null;
    const scaleMultVal = (slot.scaleInMultiplier !== null && slot.scaleInMultiplier !== undefined && slot.scaleInMultiplier !== "")
      ? Math.abs(parseFloat(slot.scaleInMultiplier))
      : 1.0;
    const prInd = slot.priorityIndicator || (needsAi ? "ai_prob" : "");
    const prOrd = slot.priorityOrder || "DESC";
    const maxBuys = (slot.maxBuyCount !== null && slot.maxBuyCount !== undefined && slot.maxBuyCount !== "")
      ? parseInt(slot.maxBuyCount, 10)
      : null;
    const cutoffVal = (slot.cutoffScore !== null && slot.cutoffScore !== undefined && slot.cutoffScore !== "")
      ? parseFloat(slot.cutoffScore)
      : null;

    const normalizedBuyGroups = normalizeRulesToGroups(slot.buyRules, "buy");
    const normalizedSellGroups = normalizeRulesToGroups(slot.sellRules, "sell");

    const kospiIndexRows = ensureStockIndicators(mergedData["069500"] || []);
    const kosdaqIndexRows = ensureStockIndicators(mergedData["229200"] || []);

    function getPriorityVal(item, ind, stockObj, rowIdx, concurrentCount) {
      if (!item) return 0;
      const key = String(ind).toLowerCase().trim();
      if (["ai_prob", "ai_win_prob", "aiprob", "ai_score", "ai 점수", "ai"].includes(key)) {
        if (typeof global.LGBMMetaModel !== "undefined" && stockObj && stockObj.rows && rowIdx >= 0) {
          try {
            const idxRows = stockObj.market === "KOSDAQ150" ? kosdaqIndexRows : kospiIndexRows;
            const sc = global.LGBMMetaModel.computeScore(stockObj, rowIdx, idxRows, concurrentCount);
            if (!isNaN(sc) && sc > 0) return sc;
          } catch (e) {}
        }
        const rawBB = Number(item.b_band_pct ?? item.bb_pct ?? 0.2);
        const disp = Number(item.disparity20 ?? 95);
        const rsi = Number(item.rsi ?? 30);
        const vr = Number(item.volume_ratio ?? 100);
        const adx = Number(item.adx ?? 30);
        const score = 167.12 - (disp * 1.253) + (rawBB * 13.89) + (rsi * 0.24) + (Math.min(300, vr) * 0.01) - (adx * 0.04);
        return Math.max(15.0, Math.min(95.0, parseFloat(score.toFixed(1))));
      }
      if (key === "volume_ratio" || key === "volumeratio" || key === "vr") return Number(item.volume_ratio ?? 0);
      if (key === "rsi") return Number(item.rsi ?? 50);
      if (key === "adx") return Number(item.adx ?? 0);
      if (key === "minus_di" || key === "minusdi") return Number(item.minus_di ?? 0);
      if (key === "plus_di" || key === "plusdi") return Number(item.plus_di ?? 0);
      if (key === "bb_pct" || key === "b_band_pct") return Number(item.bb_pct ?? 0.5);
      if (key === "disparity20" || key === "disparity") return Number(item.disparity20 ?? 100);
      if (key === "macd") return Number(item.macd ?? 0);
      if (key === "macd_osc" || key === "macdosc") return Number(item.macd_osc ?? 0);
      if (key === "stoch_k" || key === "stochk") return Number(item.stoch_k ?? 50);
      if (key === "stoch_d" || key === "stochd") return Number(item.stoch_d ?? 50);
      return Number(item.close ?? 0);
    }

    const stocks = [];
    const allDatesSet = new Set();
    const priceMap = {};

    Object.keys(mergedData).forEach((ticker) => {
      if (ticker === "069500" || ticker === "229200" || ticker === "KOSPI" || ticker === "KOSDAQ") return;
      const rawRows = mergedData[ticker];
      if (!rawRows || rawRows.length < 30) return;
      const metaFromHist = (pitEnabled && _cache.constituentHistory.ticker_meta)
        ? _cache.constituentHistory.ticker_meta[ticker]
        : null;
      const info = stocksMetaMap[ticker]
        || (metaFromHist ? { name: metaFromHist.name || ticker, market: metaFromHist.market || "KOSPI200" } : null)
        || { name: ticker, market: "KOSPI200" };
      if (market && market !== "ALL" && info.market !== market) return;

      const allRows = ensureStockIndicators(rawRows);
      const rows = allRows.filter((r) => r.date >= startDate && r.date <= endDate);
      if (rows.length < 5) return;

      const buySignals = new Array(rows.length).fill(false);
      const dateToIdx = new Map();
      const closeByDate = {};

      for (let i = 0; i < rows.length; i++) {
        const curr = rows[i];
        const prev = rows[i - 1] || null;
        buySignals[i] = normalizedBuyGroups.some(
          (g) => g.rules.length > 0 && g.rules.every((r) => checkStockRule(r, curr, prev))
        );
        dateToIdx.set(curr.date, i);
        closeByDate[curr.date] = curr.close;
        allDatesSet.add(curr.date);
      }

      priceMap[ticker] = closeByDate;
      stocks.push({
        ticker,
        name: info.name,
        market: info.market,
        rows,
        allRows,
        buySignals,
        dateToIdx,
      });
    });

    const sortedDates = Array.from(allDatesSet).sort();
    if (sortedDates.length < 5) throw new Error("Stock 선택 기간 유효 데이터 부족");

    const trades = [];
    const activePositions = {};

    for (let dayIdx = 0; dayIdx < sortedDates.length - 1; dayIdx++) {
      const currDateStr = sortedDates[dayIdx];
      const nextDateStr = sortedDates[dayIdx + 1];

      // A. Exits & Scale-in
      for (let si = 0; si < stocks.length; si++) {
        const s = stocks[si];
        const pos = activePositions[s.ticker];
        if (!pos) continue;

        const sRowIdx = s.dateToIdx.get(currDateStr);
        if (sRowIdx === undefined) continue;
        const currRow = s.rows[sRowIdx];
        const nextRow = s.rows[sRowIdx + 1];

        if (!nextRow || nextRow.open <= 0) {
          if (sRowIdx === s.rows.length - 1 && currRow.close > 0) {
            const exitP = currRow.close * (1 - feeRate);
            trades.push({
              ticker: s.ticker,
              entryDate: pos.entryDate,
              entryPrice: pos.initialBuyPrice,
              avgPrice: pos.avgPrice,
              hasScaleIn: pos.hasScaleIn,
              scaleInDate: pos.scaleInDate || "",
              totalInvested: pos.totalInvested,
              exitDate: currDateStr,
              exitPrice: exitP,
              netProfit: Math.round((exitP * pos.totalQty) - pos.totalInvested),
            });
            delete activePositions[s.ticker];
          }
          continue;
        }

        const currClose = currRow.close;
        const paperRet = ((currClose - pos.avgPrice) / pos.avgPrice) * 100;
        const isSellSignal = normalizedSellGroups.length > 0 && normalizedSellGroups.some(
          (g) => g.rules.length > 0 && g.rules.every((r) => checkStockRule(r, currRow, s.rows[sRowIdx - 1], { avgPrice: pos.avgPrice, buyPrice: pos.initialBuyPrice }))
        );

        let isExit = false;
        if (stopLoss !== null && stopLoss !== undefined && stopLoss !== "" && paperRet <= -Math.abs(Number(stopLoss))) {
          isExit = true;
        } else if (takeProfit !== null && takeProfit !== undefined && takeProfit !== "" && paperRet >= Math.abs(Number(takeProfit))) {
          isExit = true;
        } else if (isSellSignal) {
          isExit = true;
        }

        if (isExit) {
          const exitP = nextRow.open * (1 - feeRate);
          trades.push({
            ticker: s.ticker,
            entryDate: pos.entryDate,
            entryPrice: pos.initialBuyPrice,
            avgPrice: pos.avgPrice,
            hasScaleIn: pos.hasScaleIn,
            scaleInDate: pos.scaleInDate || "",
            totalInvested: pos.totalInvested,
            exitDate: nextDateStr,
            exitPrice: exitP,
            netProfit: Math.round((exitP * pos.totalQty) - pos.totalInvested),
          });
          delete activePositions[s.ticker];
        } else if (!pos.hasScaleIn && scaleDropVal !== null && scaleDropVal > 0) {
          const retVsInit = ((currClose - pos.initialBuyPrice) / pos.initialBuyPrice) * 100;
          if (retVsInit <= -scaleDropVal) {
            pos.hasScaleIn = true;
            pos.scaleInDate = nextDateStr;
            const scalePrice = nextRow.open * (1 + feeRate);
            const addInv = tradeAmount * scaleMultVal;
            pos.totalInvested += addInv;
            pos.totalQty += addInv / scalePrice;
            pos.avgPrice = pos.totalInvested / pos.totalQty;
          }
        }
      }

      // B. New Entries (with Point-in-Time universe filter)
      let newBuys = [];
      for (let si = 0; si < stocks.length; si++) {
        const s = stocks[si];
        if (activePositions[s.ticker]) continue;
        if (pitEnabled && !isConstituentOnDate(_cache.constituentHistory, s.ticker, currDateStr)) continue;
        const sRowIdx = s.dateToIdx.get(currDateStr);
        if (sRowIdx === undefined || !s.buySignals[sRowIdx]) continue;
        const nextRow = s.rows[sRowIdx + 1];
        if (!nextRow || nextRow.open <= 0) continue;
        newBuys.push({ stock: s, row: s.rows[sRowIdx], nextRow, rowIdx: sRowIdx });
      }

      if (newBuys.length > 0) {
        if (cutoffVal !== null && cutoffVal > 0 || (prInd && prInd.toLowerCase().includes("ai"))) {
          newBuys.forEach((b) => {
            b.aiScore = getPriorityVal(b.row, "ai_prob", b.stock, b.rowIdx, newBuys.length);
          });
        }
        if (cutoffVal !== null && cutoffVal > 0) {
          newBuys = newBuys.filter((b) => b.aiScore >= cutoffVal);
        }
        if (prInd && newBuys.length > 0) {
          const isAiPri = ["ai_prob", "ai_win_prob", "aiprob", "ai_score", "ai 점수", "ai"].includes(prInd.toLowerCase().trim());
          newBuys.sort((a, b) => {
            const va = isAiPri ? a.aiScore : getPriorityVal(a.row, prInd, a.stock, a.rowIdx, newBuys.length);
            const vb = isAiPri ? b.aiScore : getPriorityVal(b.row, prInd, b.stock, b.rowIdx, newBuys.length);
            return prOrd === "DESC" ? vb - va : va - vb;
          });
        }
        if (maxBuys !== null && maxBuys > 0 && newBuys.length > maxBuys) {
          newBuys.splice(maxBuys);
        }
        newBuys.forEach((item) => {
          const buyP = item.nextRow.open * (1 + feeRate);
          activePositions[item.stock.ticker] = {
            entryDate: item.nextRow.date,
            initialBuyPrice: buyP,
            avgPrice: buyP,
            hasScaleIn: false,
            scaleInDate: "",
            totalInvested: tradeAmount,
            totalQty: tradeAmount / buyP,
          };
        });
      }
    }

    // Close open positions at simulation end
    const lastDateStr = sortedDates[sortedDates.length - 1];
    stocks.forEach((s) => {
      const pos = activePositions[s.ticker];
      if (!pos) return;
      let sRowIdx = s.dateToIdx.get(lastDateStr);
      if (sRowIdx === undefined) sRowIdx = s.rows.length - 1;
      const lastRow = s.rows[sRowIdx];
      if (lastRow && lastRow.close > 0) {
        const exitP = lastRow.close * (1 - feeRate);
        trades.push({
          ticker: s.ticker,
          entryDate: pos.entryDate,
          entryPrice: pos.initialBuyPrice,
          avgPrice: pos.avgPrice,
          hasScaleIn: pos.hasScaleIn,
          scaleInDate: pos.scaleInDate || "",
          totalInvested: pos.totalInvested,
          exitDate: lastRow.date || lastDateStr,
          exitPrice: exitP,
          netProfit: Math.round((exitP * pos.totalQty) - pos.totalInvested),
        });
      }
    });

    // Mode B: 3-Stage Daily Equal-Weighted Mark-to-Market NAV (matches stock-signal/admin.html 지수기준 수익률·MDD)
    const curve = [];
    let nav = 100.0;
    for (let idx = 0; idx < sortedDates.length; idx++) {
      const dbDate = sortedDates[idx];
      if (idx === 0) {
        curve.push({ date: dbDate, nav: 100.0 });
        continue;
      }
      const prevDate = sortedDates[idx - 1];
      let retSum = 0;
      let retCnt = 0;

      for (let i = 0; i < trades.length; i++) {
        const t = trades[i];
        if (t.entryDate > dbDate || t.exitDate < dbDate) continue;
        const pm = priceMap[t.ticker];
        if (t.entryDate === dbDate && t.exitDate === dbDate) {
          if (t.entryPrice > 0) { retSum += (t.exitPrice - t.entryPrice) / t.entryPrice; retCnt++; }
        } else if (t.entryDate === dbDate) {
          const pCurr = pm && pm[dbDate];
          if (pCurr && t.entryPrice > 0) { retSum += (pCurr - t.entryPrice) / t.entryPrice; retCnt++; }
        } else if (t.entryDate < dbDate && t.exitDate > dbDate) {
          const pPrev = pm && pm[prevDate];
          const pCurr = pm && pm[dbDate];
          if (pPrev && pCurr && pPrev > 0) { retSum += (pCurr - pPrev) / pPrev; retCnt++; }
        } else if (t.exitDate === dbDate) {
          const pPrev = pm && pm[prevDate];
          if (pPrev && pPrev > 0 && t.exitPrice > 0) { retSum += (t.exitPrice - pPrev) / pPrev; retCnt++; }
        }
      }

      const dayRet = retCnt > 0 ? retSum / retCnt : 0.0;
      nav = nav * (1.0 + dayRet);
      curve.push({ date: dbDate, nav });
    }

    // Unified Yearly Mark-to-Market KRW Profit & Average Capital (for yearly KRW table)
    let dailyEngagedCapitalSum = 0;
    for (let idx = 0; idx < sortedDates.length; idx++) {
      const dbDate = sortedDates[idx];
      let dayCap = 0;
      let activeCnt = 0;
      for (let i = 0; i < trades.length; i++) {
        const t = trades[i];
        if (t.entryDate <= dbDate && t.exitDate >= dbDate) {
          activeCnt++;
          if (t.hasScaleIn && t.scaleInDate && dbDate >= t.scaleInDate) {
            dayCap += (t.totalInvested || tradeAmount);
          } else {
            dayCap += tradeAmount;
          }
        }
      }
      dailyEngagedCapitalSum += activeCnt > 0 ? dayCap : tradeAmount;
    }
    const averageCapitalBalance = sortedDates.length > 0 ? (dailyEngagedCapitalSum / sortedDates.length) : tradeAmount;

    const eqEntries = [];
    for (let idx = 0; idx < sortedDates.length; idx++) {
      const dbDate = sortedDates[idx];
      let closedNetGainSum = 0;
      let openPaperGainSum = 0;

      for (let i = 0; i < trades.length; i++) {
        const t = trades[i];
        if (t.exitDate <= dbDate) {
          closedNetGainSum += (t.netProfit || 0);
        } else if (t.entryDate <= dbDate && t.exitDate > dbDate) {
          const isScaled = t.hasScaleIn && t.scaleInDate && dbDate >= t.scaleInDate;
          const refPrice = isScaled ? (t.avgPrice || t.entryPrice) : t.entryPrice;
          const invested = isScaled ? (t.totalInvested || tradeAmount) : tradeAmount;
          const pm = priceMap[t.ticker];
          const closeP = (pm && pm[dbDate] !== undefined) ? pm[dbDate] : refPrice;
          if (refPrice > 0) {
            openPaperGainSum += Math.round(invested * ((closeP - refPrice) / refPrice));
          }
        }
      }

      const totalGain = closedNetGainSum + openPaperGainSum;
      eqEntries.push({ date: dbDate, equity: averageCapitalBalance + totalGain });
    }

    const yearlyProfit = calcYearlyProfitFromEquity(eqEntries, averageCapitalBalance);

    return {
      key: "stock",
      label: STRATEGY_META.stock.label,
      fullLabel: STRATEGY_META.stock.fullLabel,
      color: STRATEGY_META.stock.color,
      strategyName: activeInfo.name,
      capitalLabel: `평잔 ${fmtKrwShort(averageCapitalBalance)}`,
      startDate: curve[0].date,
      endDate: curve[curve.length - 1].date,
      tradeCount: trades.length,
      yearlyProfit,
      curve,
    };
  }

  // =========================================================================
  // 5. Portfolio Combiner & Synergy Analytics
  // =========================================================================
  function calcCurveStats(dates, navs) {
    if (!dates || dates.length < 2) {
      return { totalReturnPct: 0, cagr: 0, mdd: 0, volatility: 0, sharpe: 0, calmar: 0, drawdown: [0] };
    }
    const startNav = navs[0] || 100;
    const endNav = navs[navs.length - 1] || startNav;
    const totalReturnPct = ((endNav - startNav) / startNav) * 100.0;

    const d0 = new Date(dates[0]);
    const d1 = new Date(dates[dates.length - 1]);
    const years = Math.max((d1 - d0) / (1000 * 60 * 60 * 24 * 365.25), 1 / 365.25);
    const ratio = endNav / startNav;
    const cagr = ratio > 0 ? (Math.pow(ratio, 1 / years) - 1) * 100.0 : -100.0;

    let peak = navs[0];
    let mdd = 0;
    const drawdown = [];
    const dailyRets = [];

    for (let i = 0; i < navs.length; i++) {
      if (navs[i] > peak) peak = navs[i];
      const dd = peak > 0 ? ((navs[i] - peak) / peak) * 100.0 : 0;
      drawdown.push(dd);
      if (dd < mdd) mdd = dd;
      if (i > 0 && navs[i - 1] > 0) {
        dailyRets.push((navs[i] - navs[i - 1]) / navs[i - 1]);
      }
    }

    const avgDaysPerYear = dailyRets.length / years;
    const mean = dailyRets.length ? dailyRets.reduce((a, b) => a + b, 0) / dailyRets.length : 0;
    const variance = dailyRets.length > 1
      ? dailyRets.reduce((acc, r) => acc + Math.pow(r - mean, 2), 0) / (dailyRets.length - 1)
      : 0;
    const std = Math.sqrt(variance);
    const volatility = std * Math.sqrt(avgDaysPerYear) * 100.0;
    const sharpe = std > 0 ? (mean / std) * Math.sqrt(avgDaysPerYear) : 0;
    const calmar = mdd < 0 ? cagr / Math.abs(mdd) : 0;

    return { totalReturnPct, cagr, mdd, volatility, sharpe, calmar, drawdown, dailyRets };
  }

  function pearsonCorr(xs, ys) {
    const n = Math.min(xs.length, ys.length);
    if (n < 5) return 0;
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n;
    let num = 0, dx = 0, dy = 0;
    for (let i = 0; i < n; i++) {
      const a = xs[i] - mx;
      const b = ys[i] - my;
      num += a * b;
      dx += a * a;
      dy += b * b;
    }
    const denom = Math.sqrt(dx * dy);
    return denom > 0 ? num / denom : 0;
  }

  function getRebalPeriodKey(dateStr, mode) {
    const y = dateStr.slice(0, 4);
    const m = parseInt(dateStr.slice(5, 7), 10);
    if (mode === "monthly") return `${y}-${String(m).padStart(2, "0")}`;
    if (mode === "quarterly") return `${y}-Q${Math.ceil(m / 3)}`;
    if (mode === "yearly") return y;
    return "";
  }

  function combinePortfolios(strategyResults, weightsMap, rebalanceMode = "quarterly") {
    if (!strategyResults || !strategyResults.length) {
      throw new Error("선택된 전략이 없습니다.");
    }

    // 1. Common overlapping date window
    let commonStart = strategyResults[0].startDate;
    let commonEnd = strategyResults[0].endDate;
    strategyResults.forEach((r) => {
      if (r.startDate > commonStart) commonStart = r.startDate;
      if (r.endDate < commonEnd) commonEnd = r.endDate;
    });

    const dateSet = new Set();
    strategyResults.forEach((r) => {
      r.curve.forEach((pt) => {
        if (pt.date >= commonStart && pt.date <= commonEnd) {
          dateSet.add(pt.date);
        }
      });
    });
    const dates = Array.from(dateSet).sort();
    if (dates.length < 2) {
      throw new Error("선택한 전략들의 공통 기간 데이터가 부족합니다.");
    }

    // 2. Align & forward-fill each strategy's NAV onto the unified daily timeline, rebased to 100
    const aligned = {};
    strategyResults.forEach((r) => {
      const map = new Map();
      r.curve.forEach((pt) => map.set(pt.date, pt.nav));
      // Find initial NAV at or just before commonStart
      let lastVal = r.curve[0].nav;
      for (let i = 0; i < r.curve.length; i++) {
        if (r.curve[i].date <= commonStart) lastVal = r.curve[i].nav;
        else break;
      }
      const baseVal = map.has(commonStart) ? map.get(commonStart) : lastVal;
      let cur = baseVal;
      const arr = [];
      for (let i = 0; i < dates.length; i++) {
        const d = dates[i];
        if (map.has(d)) cur = map.get(d);
        arr.push(baseVal > 0 ? (cur / baseVal) * 100.0 : 100.0);
      }
      aligned[r.key] = arr;
    });

    // 3. Normalize weights
    const normWeights = {};
    let wSum = 0;
    strategyResults.forEach((r) => {
      const w = Math.max(0, Number(weightsMap && weightsMap[r.key] != null ? weightsMap[r.key] : 1));
      normWeights[r.key] = w;
      wSum += w;
    });
    strategyResults.forEach((r) => {
      normWeights[r.key] = wSum > 0 ? normWeights[r.key] / wSum : 1 / strategyResults.length;
    });

    // 4. Simulate combined portfolio NAV with optional periodic rebalancing
    const sleeves = {};
    strategyResults.forEach((r) => {
      sleeves[r.key] = 100.0 * normWeights[r.key];
    });

    const combinedNavs = [100.0];
    let prevPeriodKey = rebalanceMode !== "none" ? getRebalPeriodKey(dates[0], rebalanceMode) : "";

    for (let i = 1; i < dates.length; i++) {
      let total = 0;
      strategyResults.forEach((r) => {
        const prevN = aligned[r.key][i - 1];
        const currN = aligned[r.key][i];
        const mult = prevN > 0 ? currN / prevN : 1.0;
        sleeves[r.key] *= mult;
        total += sleeves[r.key];
      });

      if (rebalanceMode !== "none") {
        const curPeriodKey = getRebalPeriodKey(dates[i], rebalanceMode);
        if (curPeriodKey !== prevPeriodKey) {
          strategyResults.forEach((r) => {
            sleeves[r.key] = total * normWeights[r.key];
          });
          prevPeriodKey = curPeriodKey;
        }
      }
      combinedNavs.push(total);
    }

    // 5. Compute stats for combined & each individual strategy on the exact same common window
    const combinedStats = calcCurveStats(dates, combinedNavs);
    const individual = strategyResults.map((r) => {
      const navs = aligned[r.key];
      const stats = calcCurveStats(dates, navs);
      return {
        key: r.key,
        label: r.label,
        fullLabel: r.fullLabel,
        color: r.color,
        strategyName: r.strategyName,
        capitalLabel: r.capitalLabel || "",
        weightPct: Math.round(normWeights[r.key] * 1000) / 10,
        navs,
        stats,
      };
    });

    // 5-B. Aggregate Yearly KRW Profit across selected strategies (independent of rebalancing)
    const startYear = dates[0].slice(0, 4);
    const endYear = dates[dates.length - 1].slice(0, 4);
    const yearSet = new Set();
    strategyResults.forEach((r) => {
      Object.keys(r.yearlyProfit || {}).forEach((y) => {
        if (y >= startYear && y <= endYear) yearSet.add(y);
      });
    });
    const yearsSorted = Array.from(yearSet).sort();
    const yearlyTotalsByKey = {};
    strategyResults.forEach((r) => { yearlyTotalsByKey[r.key] = 0; });
    let yearlyGrandTotal = 0;

    const yearly = yearsSorted.map((y) => {
      const byKey = {};
      let rowTotal = 0;
      strategyResults.forEach((r) => {
        const val = Math.round((r.yearlyProfit && r.yearlyProfit[y]) || 0);
        byKey[r.key] = val;
        yearlyTotalsByKey[r.key] += val;
        rowTotal += val;
      });
      yearlyGrandTotal += rowTotal;
      return { year: y, byKey, total: rowTotal };
    });

    // 6. Pairwise correlation matrix + MDD synergy metric
    const correlations = [];
    for (let i = 0; i < individual.length; i++) {
      for (let j = i + 1; j < individual.length; j++) {
        correlations.push({
          a: individual[i].label,
          b: individual[j].label,
          value: pearsonCorr(individual[i].stats.dailyRets, individual[j].stats.dailyRets),
        });
      }
    }

    const weightedAvgMdd = individual.reduce(
      (acc, item) => acc + item.stats.mdd * (normWeights[item.key] || 0),
      0
    );
    const mddDefensePct = Math.abs(weightedAvgMdd) - Math.abs(combinedStats.mdd);

    return {
      startDate: dates[0],
      endDate: dates[dates.length - 1],
      dates,
      rebalanceMode,
      combined: {
        navs: combinedNavs,
        stats: combinedStats,
      },
      individual,
      correlations,
      yearly,
      yearlyTotals: {
        byKey: yearlyTotalsByKey,
        total: yearlyGrandTotal,
      },
      synergy: {
        weightedAvgMdd,
        mddDefensePct,
      },
    };
  }

  async function runStrategyBacktest(key, activeInfo, startDate, endDate, onProgress) {
    if (key === "trend") return runTrendBacktest(activeInfo, startDate, endDate, onProgress);
    if (key === "dca") return runDcaBacktest(activeInfo, startDate, endDate, onProgress);
    if (key === "asset") return runAssetBacktest(activeInfo, startDate, endDate, onProgress);
    if (key === "stock") return runStockBacktest(activeInfo, startDate, endDate, onProgress);
    throw new Error(`알 수 없는 전략: ${key}`);
  }

  global.SignalHubBacktest = {
    STRATEGY_META,
    loadActiveStrategies,
    runStrategyBacktest,
    combinePortfolios,
  };
})(window);
