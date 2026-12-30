(function () {
    const CONFIG = {
        apiUrl: window.location.origin + "/_api",
        wsUrl: (window.location.protocol === "https:" ? "wss://" : "ws://") + window.location.host + "/_api/websockets",
        lockdownToken: "s5MNWtjTM5TvCMkAzxov",
        defaultCurrency: "usdt",
        storageKey: "orion_x_lunar_crash_m3_aiml_v3",
        licenseUrl: "https://raw.githubusercontent.com/orionlogic90/OrionXLunar/refs/heads/main/licenses.json",
        licenseGraceMs: 24 * 60 * 60 * 1000,
        maxLogs: 120,
        flashDelayMs: 60,
        targetFloor: 1.15,
        targetCeil: 100.0,
        maxRecoveryFrac: 0.25,
        peakResetMult: 5.0,
        minStakeFloor: 1e-8
    };

    const bot = {
        isRunning: false,
        isPaused: false,
        isDemo: false,
        flashMode: false,
        fullScreenMode: true,
        theme: "light",
        savedDelayMs: 250,
        selectedCurrency: CONFIG.defaultCurrency,
        stakeUser: "",
        licenseKey: "",
        licenseStatus: "UNVERIFIED",
        licenseExp: "",
        licenseVerifiedAt: 0,
        realBalance: 0,
        dirtyBalance: 0,
        fiatRates: {},
        startTime: 0,
        loopTimer: null,
        pollTimer: null,
        toastTimer: null,
        ws: null,
        wsReconnectTimer: null,
        roundSeq: 0,
        roundInProgress: false,
        roundStatus: "WAIT",
        nextRoundInMs: 0,
        betPlacedThisRound: false,
        roundSettled: false,
        lastLiveMult: 1.0,
        lastCrashpoint: null,
        pendingCrashpoint: null,
        activeBet: null,
        crashHistory: [],
        stats: {
            bets: 0,
            wins: 0,
            losses: 0,
            wagered: 0,
            profit: 0,
            startBal: 0,
            currentBal: 0,
            winStreak: 0,
            lossStreak: 0
        },
        cfg: {
            baseStakePct: 0.2,
            usePctStake: true,
            bufferVal: 1.1,
            targetMin: 1.35,
            targetMax: 2.2,
            peakResetMult: 5.0,
            maxRecoveryFrac: 0.25,
            betLeadMs: 6000,
            delayMs: 250,
            stopOnWin: false,
            targetProfitOn: false,
            targetProfitVal: 0,
            stopLossOn: false,
            stopLossVal: 0,
            cycleProfit: 0,
            lossAkumulasi: 0,
            lossStreak: 0,
            lastLossAmount: 0,
            currentBet: 0,
            customRules: [
                { enabled: true, trigger: "on_win", triggerVal: 0, action: "reset_bet", actionVal: 0 },
                { enabled: true, trigger: "on_loss", triggerVal: 0, action: "mult_pct", actionVal: 100 }
            ]
        }
    };

    const mlTargetModel = {
        weights: [0.34, 0.42, 0.24],
        lastBucket: 1,
        lastTarget: null,
        lr: 0.16,
        step: 0
    };

    function toNum(v, fallback) {
        const n = Number(v);
        return Number.isFinite(n) ? n : fallback;
    }

    function clamp(x, lo, hi) {
        return Math.max(lo, Math.min(hi, x));
    }

    function normalizeLicenseKey(raw) {
        const s = String(raw || "").trim().toLowerCase();
        if (!s) return "";
        const parts = s.split(/[_-]+/);
        const candidate = parts.length > 1 ? parts.slice().sort((a, b) => b.length - a.length)[0] : s;
        return candidate.replace(/[^a-f0-9]/g, "");
    }

    function isExpired(expStr) {
        if (!expStr) return false;
        const ts = Date.parse(String(expStr).trim() + (String(expStr).length <= 10 ? "T23:59:59Z" : ""));
        if (!Number.isFinite(ts)) return false;
        return Date.now() > ts;
    }

    function hasActiveLicense() {
        return bot.licenseStatus === "VALID" && !isExpired(bot.licenseExp);
    }

    function statsWindow(arr, n) {
        const slice = arr.slice(-n);
        if (!slice.length) return { avg: 2.0, std: 1.0, lowRate: 0.25, streakLow: 0 };
        const avg = slice.reduce((a, b) => a + b, 0) / slice.length;
        const variance = slice.reduce((a, b) => a + Math.pow(b - avg, 2), 0) / slice.length;
        const lowRate = slice.filter(x => x < 1.5).length / slice.length;
        let streakLow = 0;
        for (let i = slice.length - 1; i >= 0; i--) {
            if (slice[i] < 1.5) streakLow++;
            else break;
        }
        return { avg, std: Math.sqrt(variance), lowRate, streakLow };
    }

    function updateAiReward(win) {
        const idx = mlTargetModel.lastBucket;
        const reward = win ? 1.0 : -0.9;
        const w = mlTargetModel.weights;
        w[idx] = clamp(w[idx] + mlTargetModel.lr * reward, 0.15, 2.5);
        const sum = w.reduce((a, b) => a + b, 0) || 1;
        mlTargetModel.weights = w.map(v => Number((v / sum).toFixed(4)));
    }

    function sampleWeightedIndex(probs) {
        const r = Math.random();
        let acc = 0;
        for (let i = 0; i < probs.length; i++) {
            acc += probs[i];
            if (r <= acc) return i;
        }
        return probs.length - 1;
    }

    function computeAiMlTarget() {
        const c = bot.cfg;
        const lo = clamp(toNum(c.targetMin, 1.35), CONFIG.targetFloor, CONFIG.targetCeil);
        const hi = clamp(toNum(c.targetMax, 2.2), lo, CONFIG.targetCeil);
        const span = Math.max(0.05, hi - lo);
        const h = bot.crashHistory || [];

        mlTargetModel.step++;

        const sShort = statsWindow(h, Math.min(6, h.length || 6));
        const sMid = statsWindow(h, Math.min(20, h.length || 20));
        const lastCp = h.length ? h[h.length - 1] : 2.0;

        const regimeScore = clamp(
            0.52
            + (sMid.avg - 2.0) * 0.18
            + (lastCp - 2.0) * 0.05
            - sShort.lowRate * 0.4
            - sShort.streakLow * 0.07
            - clamp(sMid.std / 14, 0, 0.18),
            0.05,
            0.95
        );

        const recPenalty = c.lossAkumulasi > 0 ? 0.18 : 0.0;
        const rawProbs = [
            mlTargetModel.weights[0] * (1.25 - regimeScore * 0.55 + recPenalty),
            mlTargetModel.weights[1] * (0.95 + (1 - Math.abs(regimeScore - 0.5) * 2) * 0.35),
            mlTargetModel.weights[2] * (0.55 + regimeScore * 1.15 - recPenalty * 0.6)
        ];
        const sumP = rawProbs.reduce((a, b) => a + b, 0) || 1;
        const probs = rawProbs.map(p => p / sumP);

        const bucket = sampleWeightedIndex(probs);
        mlTargetModel.lastBucket = bucket;

        const ranges = [
            [0.05, 0.35],
            [0.32, 0.68],
            [0.62, 1.00]
        ];
        const [rLo, rHi] = ranges[bucket];
        const frac = rLo + Math.random() * (rHi - rLo);
        let target = lo + span * frac;

        if (mlTargetModel.lastTarget !== null && span >= 0.25 && Math.abs(target - mlTargetModel.lastTarget) < 0.03) {
            target = target + (target - lo < span * 0.5 ? 0.12 : -0.12);
        }

        target = Number(clamp(target, lo, hi).toFixed(2));
        mlTargetModel.lastTarget = target;
        return target;
    }

    function showToast(msg, tone) {
        const el = document.getElementById("oxl-toast");
        if (!el) return;
        el.textContent = msg;
        el.className = "m3-snackbar show " + (tone || "info");
        if (bot.toastTimer) clearTimeout(bot.toastTimer);
        bot.toastTimer = setTimeout(() => {
            el.className = "m3-snackbar";
        }, 2200);
    }

    function setHeaderNote(text, tone) {
        const el = document.getElementById("oxl-hdr-note");
        if (!el) return;
        if (!text) {
            el.textContent = "";
            el.className = "m3-chip";
            return;
        }
        el.textContent = text;
        el.className = "m3-chip show " + (tone || "warn");
    }

    function applyTheme(panel) {
        if (!panel) return;
        const t = ["light", "dark", "blue"].includes(bot.theme) ? bot.theme : "light";
        panel.setAttribute("data-theme", t);
        const sel = document.getElementById("acc-theme");
        if (sel && sel.value !== t) sel.value = t;
    }

    function getPctBaseStake() {
        const bal = bot.isDemo ? bot.dirtyBalance : bot.realBalance;
        const pct = clamp(toNum(bot.cfg.baseStakePct, 0.2), 0.01, 25);
        if (bal > 0) return Number((bal * (pct / 100.0)).toFixed(8));
        return CONFIG.minStakeFloor;
    }

    function loadConfig() {
        try {
            const raw = localStorage.getItem(CONFIG.storageKey);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (typeof parsed.flashMode === "boolean") bot.flashMode = parsed.flashMode;
            if (typeof parsed.fullScreenMode === "boolean") bot.fullScreenMode = parsed.fullScreenMode;
            if (typeof parsed.theme === "string" && ["light", "dark", "blue"].includes(parsed.theme)) bot.theme = parsed.theme;
            if (typeof parsed.licenseKey === "string") bot.licenseKey = parsed.licenseKey;
            if (typeof parsed.licenseStatus === "string") bot.licenseStatus = parsed.licenseStatus;
            if (typeof parsed.licenseExp === "string") bot.licenseExp = parsed.licenseExp;
            if (typeof parsed.licenseVerifiedAt === "number") bot.licenseVerifiedAt = parsed.licenseVerifiedAt;
            if (Array.isArray(parsed.aiWeights) && parsed.aiWeights.length === 3) {
                mlTargetModel.weights = parsed.aiWeights.map(v => clamp(toNum(v, 0.33), 0.05, 1));
            }
            if (parsed && parsed.cfg) {
                const src = parsed.cfg;
                Object.assign(bot.cfg, src);
                bot.cfg.baseStakePct = clamp(toNum(src.baseStakePct, 0.2), 0.01, 25);
                bot.cfg.usePctStake = typeof src.usePctStake === "boolean" ? src.usePctStake : true;
                bot.cfg.bufferVal = Math.max(0.01, toNum(src.bufferVal, 1.1));
                bot.cfg.targetMin = clamp(toNum(src.targetMin, 1.35), CONFIG.targetFloor, CONFIG.targetCeil);
                bot.cfg.targetMax = clamp(toNum(src.targetMax, 2.2), bot.cfg.targetMin, CONFIG.targetCeil);
                bot.cfg.peakResetMult = Math.max(1.2, toNum(src.peakResetMult, 5.0));
                bot.cfg.maxRecoveryFrac = clamp(toNum(src.maxRecoveryFrac, 0.25), 0.01, 1.0);
                bot.cfg.betLeadMs = Math.max(500, parseInt(src.betLeadMs, 10) || 6000);
                bot.cfg.customRules = Array.isArray(src.customRules) ? src.customRules : bot.cfg.customRules;
                bot.cfg.currentBet = 0;
                bot.cfg.cycleProfit = 0;
                bot.cfg.lossAkumulasi = 0;
                bot.cfg.lossStreak = 0;
                bot.cfg.lastLossAmount = 0;
                bot.savedDelayMs = Math.max(50, toNum(src.delayMs, 250));
            }
            if (parsed && parsed.currency) {
                bot.selectedCurrency = String(parsed.currency).toLowerCase();
            }
        } catch (_) {}
    }

    function saveConfig(notifyPopup) {
        try {
            const c = bot.cfg;
            localStorage.setItem(CONFIG.storageKey, JSON.stringify({
                currency: bot.selectedCurrency,
                flashMode: bot.flashMode,
                fullScreenMode: bot.fullScreenMode,
                theme: bot.theme,
                licenseKey: bot.licenseKey,
                licenseStatus: bot.licenseStatus,
                licenseExp: bot.licenseExp,
                licenseVerifiedAt: bot.licenseVerifiedAt,
                aiWeights: mlTargetModel.weights,
                cfg: {
                    baseStakePct: c.baseStakePct,
                    usePctStake: c.usePctStake,
                    bufferVal: c.bufferVal,
                    targetMin: c.targetMin,
                    targetMax: c.targetMax,
                    peakResetMult: c.peakResetMult,
                    maxRecoveryFrac: c.maxRecoveryFrac,
                    betLeadMs: c.betLeadMs,
                    delayMs: bot.flashMode ? bot.savedDelayMs : c.delayMs,
                    stopOnWin: c.stopOnWin,
                    targetProfitOn: c.targetProfitOn,
                    targetProfitVal: c.targetProfitVal,
                    stopLossOn: c.stopLossOn,
                    stopLossVal: c.stopLossVal,
                    customRules: c.customRules
                }
            }));
            if (notifyPopup) showToast("Settings saved", "ok");
        } catch (err) {
            showToast(err.message || "Save failed", "err");
        }
    }

    function updateLicenseBadge() {
        const el = document.getElementById("acc-lic-status");
        const expEl = document.getElementById("acc-lic-exp");
        if (expEl) expEl.textContent = bot.licenseExp ? `Exp: ${bot.licenseExp}` : "Exp: -";
        if (!el) return;
        const active = hasActiveLicense();
        el.textContent = active ? "VALID" : (bot.licenseStatus || "UNVERIFIED");
        el.className = "m3-lic-badge " + (
            active ? "ok" : (bot.licenseStatus === "EXPIRED" || bot.licenseStatus === "INVALID" ? "err" : "idle")
        );
    }

    async function verifyLicense() {
        const inp = document.getElementById("acc-license-key");
        const rawKey = inp ? inp.value.trim() : bot.licenseKey;
        bot.licenseKey = rawKey;
        const normKey = normalizeLicenseKey(rawKey);
        if (!normKey) {
            bot.licenseStatus = "EMPTY";
            bot.licenseExp = "";
            updateLicenseBadge();
            saveConfig(false);
            showToast("Enter license key first", "err");
            return false;
        }
        try {
            const res = await fetch(CONFIG.licenseUrl, { cache: "no-store" });
            if (!res.ok) throw new Error("HTTP " + res.status);
            const data = await res.json();
            const map = (data && data.hashes) || {};
            const entry = map[normKey] || map[rawKey.toLowerCase()];
            if (!entry || entry.active === false) {
                bot.licenseStatus = "INVALID";
                bot.licenseExp = entry && entry.exp ? String(entry.exp) : "";
                updateLicenseBadge();
                saveConfig(false);
                showToast("License invalid", "err");
                return false;
            }
            const expStr = entry.exp ? String(entry.exp) : "";
            bot.licenseExp = expStr;
            if (isExpired(expStr)) {
                bot.licenseStatus = "EXPIRED";
                updateLicenseBadge();
                saveConfig(false);
                showToast("License expired", "err");
                return false;
            }
            bot.licenseStatus = "VALID";
            bot.licenseVerifiedAt = Date.now();
            updateLicenseBadge();
            saveConfig(false);
            return true;
        } catch (_) {
            if (
                bot.licenseStatus === "VALID" &&
                bot.licenseVerifiedAt &&
                (Date.now() - bot.licenseVerifiedAt) <= CONFIG.licenseGraceMs &&
                !isExpired(bot.licenseExp)
            ) {
                updateLicenseBadge();
                showToast("License valid (grace)", "info");
                return true;
            }
            bot.licenseStatus = "ERROR";
            updateLicenseBadge();
            showToast("License check failed", "err");
            return false;
        }
    }

    function getAuthToken() {
        const el = document.getElementById("p-token");
        if (el && el.value && el.value.trim().length >= 10) return el.value.trim();
        return (localStorage.getItem("apitoken") || localStorage.getItem("orion_token") || "").trim();
    }

    function saveToken(tok) {
        if (!tok) return;
        try {
            localStorage.setItem("apitoken", tok);
            localStorage.setItem("orion_token", tok);
        } catch (_) {}
    }

    async function syncUserInfo() {
        const token = getAuthToken();
        if (!token) return null;
        try {
            const res = await fetch(CONFIG.apiUrl + "/graphql", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-access-token": token
                },
                body: JSON.stringify({
                    query: "query{user{name balances{available{amount currency}}}}"
                })
            });
            const json = await res.json();
            const user = json && json.data && json.data.user;
            if (!user) return null;
            bot.stakeUser = user.name || "";
            window.__ORION_USER__ = bot.stakeUser;
            const balances = user.balances || [];
            const sel = document.getElementById("p-currency");
            const existing = new Set(Array.from(sel ? sel.options : []).map(o => o.value));
            let matchedBal = null;

            balances.forEach(b => {
                const av = b && b.available;
                if (!av || !av.currency) return;
                const cur = String(av.currency).toLowerCase();
                if (sel && !existing.has(cur)) {
                    const opt = document.createElement("option");
                    opt.value = cur;
                    opt.textContent = cur.toUpperCase();
                    sel.appendChild(opt);
                    existing.add(cur);
                }
                if (cur === bot.selectedCurrency.toLowerCase()) {
                    matchedBal = parseFloat(av.amount) || 0;
                }
            });

            if (matchedBal === null && balances.length > 0) {
                const first = balances[0].available || {};
                bot.selectedCurrency = String(first.currency || CONFIG.defaultCurrency).toLowerCase();
                matchedBal = parseFloat(first.amount) || 0;
            }
            if (sel && bot.selectedCurrency) sel.value = bot.selectedCurrency;
            bot.realBalance = matchedBal || 0;
            if (!bot.isDemo) bot.dirtyBalance = bot.realBalance;
            if (window.OrionBridge && typeof window.OrionBridge.onUsernameDetected === "function") {
                try { window.OrionBridge.onUsernameDetected(bot.stakeUser); } catch (_) {}
            }
            return user;
        } catch (err) {
            upsertLogRow("sync", bot.stats.bets || "-", "SYNC", "-", "-", err.message, "loss");
            return null;
        }
    }

    async function fetchCurrentBalance() {
        if (!hasActiveLicense()) return bot.isDemo ? bot.dirtyBalance : bot.realBalance;
        await syncUserInfo();
        return bot.isDemo ? bot.dirtyBalance : bot.realBalance;
    }

    async function updateFiatRatesOnce() {
        return bot.fiatRates;
    }

    function upsertLogRow(roundKey, noTrade, rule, betAmount, targetLabel, result, tone) {
        const box = document.getElementById("p-logs");
        if (!box) return;
        const html =
            `<span class="c-no">${noTrade}</span>` +
            `<span class="c-rule">${rule}</span>` +
            `<span class="c-bet">${betAmount}</span>` +
            `<span class="c-tgt">${targetLabel}</span>` +
            `<span class="c-res" title="${String(result).replace(/"/g, "&quot;")}">${result}</span>`;

        let row = roundKey ? box.querySelector(`[data-round-key="${CSS.escape(String(roundKey))}"]`) : null;
        if (row) {
            row.className = "m3-log-row " + (tone || "info");
            row.innerHTML = html;
            return;
        }
        row = document.createElement("div");
        row.className = "m3-log-row " + (tone || "info");
        if (roundKey) row.setAttribute("data-round-key", String(roundKey));
        row.innerHTML = html;
        box.prepend(row);
        while (box.children.length > CONFIG.maxLogs) box.removeChild(box.lastChild);
    }

    function stopBotNow(reason) {
        bot.isRunning = false;
        bot.isPaused = false;
        bot.roundInProgress = false;
        setHeaderNote("");
        if (bot.loopTimer) clearTimeout(bot.loopTimer);
        if (bot.pollTimer) clearInterval(bot.pollTimer);
        if (bot.wsReconnectTimer) clearTimeout(bot.wsReconnectTimer);
        if (bot.ws) {
            try { bot.ws.close(); } catch (_) {}
            bot.ws = null;
        }
        toggleStartStop(false);
        upsertLogRow("stop", bot.stats.bets || "-", "STOP", "-", "-", reason, "info");
    }

    function applyCustomRules(win, pnlCalc, stake) {
        const c = bot.cfg;
        const rules = c.customRules || [];
        let matchedRule = win ? "WIN" : "LOSE";
        let anyMatched = false;
        const pctBase = getPctBaseStake();

        for (let i = 0; i < rules.length; i++) {
            const r = rules[i];
            if (!r || !r.enabled) continue;
            const val = toNum(r.triggerVal, 0);
            let matched = false;
            if (r.trigger === "on_win") matched = win;
            else if (r.trigger === "on_loss") matched = !win;
            else if (r.trigger === "win_streak") matched = win && bot.stats.winStreak >= Math.max(1, val);
            else if (r.trigger === "loss_streak") matched = !win && c.lossStreak >= Math.max(1, val);
            else if (r.trigger === "profit_gte") matched = bot.stats.profit >= val;
            else if (r.trigger === "loss_lte") matched = bot.stats.profit <= -Math.abs(val);

            if (!matched) continue;
            anyMatched = true;
            matchedRule = "R#" + (i + 1);
            const actVal = toNum(r.actionVal, 0);
            if (r.action === "reset_bet") {
                c.currentBet = pctBase;
                c.lossStreak = 0;
                c.lastLossAmount = 0;
            } else if (r.action === "mult_pct") {
                const ref = Math.max(pctBase, c.currentBet || stake || pctBase);
                c.currentBet = Number((ref * (1 + actVal / 100)).toFixed(8));
            } else if (r.action === "set_chance") {
                const t = clamp(actVal, CONFIG.targetFloor, CONFIG.targetCeil);
                c.targetMin = t;
                c.targetMax = t;
            } else if (r.action === "stop_bot") {
                stopBotNow(matchedRule);
                return { stopped: true, ruleLabel: matchedRule };
            }
        }

        if (!anyMatched && !win) {
            c.lossStreak++;
            c.lastLossAmount = Math.abs(pnlCalc || stake);
        } else if (win) {
            c.lossStreak = 0;
            c.lastLossAmount = 0;
        }
        return { stopped: false, ruleLabel: matchedRule };
    }

    function computeMlAdaptiveTarget() {
        return computeAiMlTarget();
    }

    function computeNextStake(target) {
        const c = bot.cfg;
        const bal = bot.isDemo ? bot.dirtyBalance : bot.realBalance;
        const pctStake = getPctBaseStake();
        let stake = c.usePctStake
            ? pctStake
            : Math.max(CONFIG.minStakeFloor, toNum(c.currentBet, pctStake));
        if (c.currentBet > stake) stake = c.currentBet;
        if (c.lossAkumulasi > 0 && bal > 0) {
            const denom = Math.max(target - 1.0, 0.25);
            const rec = Math.min(bal * c.maxRecoveryFrac, (c.lossAkumulasi / denom) * c.bufferVal);
            stake = Math.max(stake, rec);
        }
        if (bal > 0 && stake > bal) stake = bal;
        return Number(Math.max(CONFIG.minStakeFloor, stake).toFixed(8));
    }

    function renderCrashStrip() {
        const strip = document.getElementById("oxl-crash-strip");
        if (!strip) return;
        const items = bot.crashHistory.slice(-12);
        strip.innerHTML = items.map(v => {
            const cls = v >= 2.0 ? "hi" : (v >= 1.5 ? "mid" : "lo");
            return `<span class="m3-cp ${cls}">${v.toFixed(2)}x</span>`;
        }).join("");
    }

    function updateLiveScoreUI() {
        const multEl = document.getElementById("oxl-live-mult");
        const stEl = document.getElementById("oxl-round-state");
        const cdEl = document.getElementById("oxl-next-cd");
        if (multEl) {
            const val = bot.roundStatus === "CRASH" && bot.lastCrashpoint
                ? bot.lastCrashpoint
                : bot.lastLiveMult;
            multEl.textContent = Number(val || 1.0).toFixed(2) + "x";
            multEl.className = "m3-mult " + (
                bot.roundStatus === "CRASH" ? "crash" : (bot.roundInProgress ? "live" : "wait")
            );
        }
        if (stEl) stEl.textContent = bot.roundStatus;
        if (cdEl) {
            cdEl.textContent = bot.nextRoundInMs > 0
                ? "next " + (bot.nextRoundInMs / 1000).toFixed(1) + "s"
                : (bot.lastCrashpoint ? "last " + bot.lastCrashpoint.toFixed(2) + "x" : "idle");
        }
        renderCrashStrip();
    }

    async function fetchCrashHistory() {
        const token = getAuthToken();
        try {
            const headers = { "Content-Type": "application/json" };
            if (token) headers["x-access-token"] = token;
            const res = await fetch(CONFIG.apiUrl + "/graphql", {
                method: "POST",
                headers,
                body: JSON.stringify({
                    operationName: "CrashGameListHistory",
                    variables: { limit: 40, offset: 0 },
                    query: "query CrashGameListHistory($limit: Int, $offset: Int) { crashGameList(limit: $limit, offset: $offset) { id startTime crashpoint } }"
                })
            });
            const json = await res.json();
            const list = json && json.data && json.data.crashGameList;
            if (Array.isArray(list) && list.length) {
                const cps = list.slice().reverse().map(g => parseFloat(g.crashpoint)).filter(v => Number.isFinite(v) && v > 0);
                if (cps.length) {
                    const prevLast = bot.crashHistory.length ? bot.crashHistory[bot.crashHistory.length - 1] : null;
                    const newLast = cps[cps.length - 1];
                    bot.crashHistory = cps.slice(-120);
                    bot.lastCrashpoint = newLast;
                    if (prevLast !== null && newLast !== prevLast) {
                        onCrashpointEvent(newLast);
                    } else {
                        updateLiveScoreUI();
                    }
                }
            }
        } catch (_) {}
    }

    async function sendCrashBet(amount, cashoutAt) {
        const token = getAuthToken();
        const payload = {
            operationName: "MultiplayerCrashBet",
            variables: {
                amount: Number(Number(amount).toFixed(8)),
                currency: String(bot.selectedCurrency || CONFIG.defaultCurrency).toLowerCase(),
                cashoutAt: Number(clamp(Number(cashoutAt), CONFIG.targetFloor, CONFIG.targetCeil).toFixed(2))
            },
            query: "mutation MultiplayerCrashBet($amount: Float!, $currency: CurrencyEnum!, $cashoutAt: Float!) {\n  multiplayerCrashBet(amount: $amount, currency: $currency, cashoutAt: $cashoutAt) {\n    id\n    user { id name }\n    payoutMultiplier\n    gameId\n    amount\n    payout\n    currency\n    result\n    cashoutAt\n    updatedAt\n  }\n}"
        };
        const res = await fetch(CONFIG.apiUrl + "/graphql", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-access-token": token,
                "x-lockdown-token": CONFIG.lockdownToken
            },
            body: JSON.stringify(payload)
        });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = { rawText: text }; }
        if (!res.ok) json._httpStatus = res.status;
        return json;
    }

    async function sendCrashCashout() {
        const token = getAuthToken();
        const payload = {
            operationName: "MultiplayerCrashCashout",
            query: "mutation MultiplayerCrashCashout {\n  multiplayerCrashCashout {\n    id\n    user {\n      id\n      name\n    }\n    payoutMultiplier\n    gameId\n    amount\n    payout\n    currency\n    result\n    cashoutAt\n    updatedAt\n  }\n}"
        };
        const res = await fetch(CONFIG.apiUrl + "/graphql", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-access-token": token,
                "x-lockdown-token": CONFIG.lockdownToken
            },
            body: JSON.stringify(payload)
        });
        try { return await res.json(); } catch (_) { return null; }
    }

    function finalizeCrashRound(win, exitMult, crashpoint) {
        if (!bot.activeBet || bot.roundSettled) return;
        const ab = bot.activeBet;
        const stake = ab.stake;
        const target = ab.target;
        const cpVal = toNum(crashpoint, exitMult || bot.lastLiveMult || 0);
        const pnlCalc = win ? stake * (target - 1.0) : -stake;

        updateAiReward(win);
        saveConfig(false);

        bot.stats.bets++;
        bot.stats.wagered += stake;
        if (win) {
            bot.stats.wins++;
            bot.stats.winStreak++;
            bot.stats.lossStreak = 0;
            bot.cfg.lossAkumulasi = 0;
        } else {
            bot.stats.losses++;
            bot.stats.winStreak = 0;
            bot.stats.lossStreak++;
            bot.cfg.lossAkumulasi += stake;
        }

        if (!bot.isDemo) bot.realBalance = Math.max(0, bot.realBalance + pnlCalc);
        else bot.dirtyBalance = Math.max(0, bot.dirtyBalance + pnlCalc);
        bot.stats.currentBal = bot.isDemo ? bot.dirtyBalance : bot.realBalance;
        bot.stats.profit = bot.stats.currentBal - bot.stats.startBal;
        bot.cfg.cycleProfit += pnlCalc;

        const resRule = applyCustomRules(win, pnlCalc, stake);
        const pnlStr = (pnlCalc >= 0 ? "+" : "-") + Math.abs(pnlCalc).toFixed(4) + " @" + cpVal.toFixed(2) + "x";

        upsertLogRow(
            ab.roundKey,
            ab.displayNo,
            resRule.ruleLabel,
            stake.toFixed(4),
            target.toFixed(2) + "x",
            pnlStr,
            win ? "win" : "loss"
        );

        bot.roundSettled = true;
        bot.activeBet = null;
        bot.betPlacedThisRound = false;
        bot.pendingCrashpoint = null;
        updateStatsDisplay();

        if (resRule.stopped) return;
        const c = bot.cfg;
        const eps = 1e-12;
        if (c.stopOnWin && win) {
            stopBotNow("stop on win");
            return;
        }
        if (c.targetProfitOn && c.targetProfitVal > 0 && bot.stats.profit + eps >= c.targetProfitVal) {
            stopBotNow("TP>=" + c.targetProfitVal);
            return;
        }
        if (c.stopLossOn && c.stopLossVal > 0 && bot.stats.profit - eps <= -c.stopLossVal) {
            stopBotNow("SL<=-" + c.stopLossVal);
        }
    }

    function onCrashpointEvent(cp) {
        const val = toNum(cp, 0);
        if (val <= 0) return;
        bot.roundInProgress = false;
        bot.roundStatus = "CRASH";
        bot.nextRoundInMs = 0;
        bot.lastCrashpoint = val;
        bot.lastLiveMult = val;
        bot.pendingCrashpoint = val;
        bot.crashHistory.push(val);
        if (bot.crashHistory.length > 120) bot.crashHistory.shift();

        if (bot.activeBet && !bot.roundSettled) {
            finalizeCrashRound(val >= bot.activeBet.target, val, val);
        }
        if (val >= bot.cfg.peakResetMult && (bot.cfg.lossAkumulasi > 0 || bot.stats.winStreak > 0)) {
            bot.cfg.lossAkumulasi = 0;
            bot.stats.winStreak = 0;
        }
        bot.betPlacedThisRound = false;
        bot.roundSettled = false;
        if (bot.isRunning && !bot.isPaused) setHeaderNote("");
        updateLiveScoreUI();
        updateStatsDisplay();
    }

    async function placeCrashRoundBet() {
        if (!bot.isRunning || bot.isPaused || !hasActiveLicense()) return;
        if (bot.betPlacedThisRound || bot.activeBet) return;
        const target = computeMlAdaptiveTarget();
        const amount = computeNextStake(target);
        const roundKey = "r_" + (++bot.roundSeq);
        const displayNo = bot.stats.bets + 1;

        bot.betPlacedThisRound = true;
        bot.roundSettled = false;
        upsertLogRow(roundKey, displayNo, "OPEN", amount.toFixed(4), target.toFixed(2) + "x", "placed", "info");

        try {
            const raw = await sendCrashBet(amount, target);
            const bet = raw && raw.data && raw.data.multiplayerCrashBet;
            if (!bet || !bet.id) {
                const errMsg = (raw && raw.errors && raw.errors[0] && raw.errors[0].message) || (raw && raw._httpStatus ? "HTTP " + raw._httpStatus : "no bet");
                upsertLogRow(roundKey, displayNo, "ERR", amount.toFixed(4), target.toFixed(2) + "x", String(errMsg).slice(0, 28), "loss");
                bot.betPlacedThisRound = false;
                return;
            }
            const stakeVal = parseFloat(bet.amount) || amount;
            const targetVal = parseFloat(bet.cashoutAt) || target;
            bot.activeBet = {
                id: bet.id,
                roundKey,
                displayNo,
                stake: stakeVal,
                target: targetVal
            };
            upsertLogRow(roundKey, displayNo, "OPEN", stakeVal.toFixed(4), targetVal.toFixed(2) + "x", "placed", "info");
            updateStatsDisplay();
        } catch (err) {
            bot.betPlacedThisRound = false;
            upsertLogRow(roundKey, displayNo, "NET", amount.toFixed(4), target.toFixed(2) + "x", err.message, "loss");
        }
    }

    function connectCrashWS() {
        const token = getAuthToken();
        if (!token || !bot.isRunning || !hasActiveLicense()) return;
        try {
            const ws = new WebSocket(CONFIG.wsUrl, "graphql-transport-ws");
            bot.ws = ws;
            ws.onopen = () => {
                ws.send(JSON.stringify({ type: "connection_init", payload: { "x-access-token": token } }));
            };
            ws.onmessage = ev => {
                try {
                    const msg = JSON.parse(ev.data);
                    if (msg.type === "connection_ack") {
                        ws.send(JSON.stringify({
                            id: "crash-1",
                            type: "subscribe",
                            payload: {
                                query: "subscription { crash { event { __typename ... on MultiplayerCrash { id status multiplier startTime nextRoundIn crashpoint elapsed timestamp cashedIn { id amount payout result cashoutAt payoutMultiplier } } ... on MultiplayerCrashBet { id user { id name } payoutMultiplier gameId amount payout currency result cashoutAt } } } }"
                            }
                        }));
                    } else if (msg.type === "next") {
                        const data = msg.payload && msg.payload.data && msg.payload.data.crash && msg.payload.data.crash.event;
                        if (!data) return;
                        if (data.multiplier) {
                            bot.lastLiveMult = parseFloat(data.multiplier) || 1.0;
                            bot.roundInProgress = data.status === "in_progress";
                            bot.roundStatus = data.status ? String(data.status).toUpperCase() : (bot.roundInProgress ? "LIVE" : "WAIT");
                        }
                        if (data.nextRoundIn !== undefined) {
                            bot.nextRoundInMs = Math.max(0, Number(data.nextRoundIn) || 0);
                            if (bot.nextRoundInMs > 0) bot.roundStatus = "WAIT";
                        }
                        if (data.result === "autocashout" && bot.activeBet && !bot.roundSettled) {
                            const mult = parseFloat(data.payoutMultiplier) || bot.activeBet.target;
                            bot.roundStatus = "CASHOUT";
                            finalizeCrashRound(true, mult, mult);
                        }
                        if (data.status === "crash" && data.crashpoint !== undefined) {
                            onCrashpointEvent(data.crashpoint);
                        } else {
                            updateLiveScoreUI();
                        }
                        if (data.nextRoundIn !== undefined && Number(data.nextRoundIn) > 0 && Number(data.nextRoundIn) <= bot.cfg.betLeadMs) {
                            placeCrashRoundBet();
                        }
                    }
                } catch (_) {}
            };
            ws.onclose = () => {
                if (bot.isRunning && hasActiveLicense()) {
                    bot.wsReconnectTimer = setTimeout(connectCrashWS, 3000);
                }
            };
        } catch (_) {}
    }

    function updateStatsDisplay() {
        const set = (id, v) => {
            const el = document.getElementById(id);
            if (el) el.textContent = v;
        };
        const bal = bot.isDemo ? bot.dirtyBalance : bot.realBalance;
        const elapsedSec = bot.startTime ? Math.max(0.1, (Date.now() - bot.startTime) / 1000) : 0;
        const bps = elapsedSec ? (bot.stats.bets / elapsedSec).toFixed(1) : "0.0";
        const sign = bot.stats.profit >= 0 ? "+" : "-";
        set("st-balance", bal.toFixed(8));
        set("st-wagered", bot.stats.wagered.toFixed(8));
        set("st-profit", sign + Math.abs(bot.stats.profit).toFixed(8));
        set("st-speed", bps + " b/s");
        set("st-nextbet", (bot.cfg.currentBet || getPctBaseStake()).toFixed(8));
        set("st-streak", `W:${bot.stats.winStreak} L:${bot.cfg.lossStreak}`);
        set("st-wl", `${bot.stats.wins}/${bot.stats.losses}`);
        set("st-cycle", ((bot.cfg.cycleProfit >= 0 ? "+" : "-") + Math.abs(bot.cfg.cycleProfit).toFixed(8)));
        set("rl-user-tag", bot.stakeUser ? `@${bot.stakeUser}` : "NO-USER");
        set("acc-user-val", bot.stakeUser ? `@${bot.stakeUser}` : "Not synced");
        const bCo = document.getElementById("oxl-cashout-now");
        if (bCo) bCo.disabled = !(bot.isRunning && bot.roundInProgress && bot.activeBet && !bot.roundSettled);
        updateLiveScoreUI();
    }

    function toggleStartStop(running) {
        const st = document.getElementById("botStatus");
        const bStart = document.getElementById("p-start");
        const bPause = document.getElementById("p-pause");
        const bStop = document.getElementById("p-stop");
        if (st) {
            st.textContent = running ? (bot.isPaused ? "PAUSED" : "RUN") : "STOP";
            st.style.color = running ? (bot.isPaused ? "#FBBF24" : "#34D399") : "#FCA5A5";
        }
        if (bStart) bStart.disabled = running && !bot.isPaused;
        if (bPause) bPause.disabled = !running;
        if (bStop) bStop.disabled = !running;
        updateStatsDisplay();
    }

    function readFormToConfig() {
        const c = bot.cfg;
        c.baseStakePct = clamp(toNum(document.getElementById("rl-stake-pct").value, 0.2), 0.01, 25);
        c.usePctStake = !!document.getElementById("rl-use-pct").checked;
        c.bufferVal = Math.max(0.01, toNum(document.getElementById("rl-buffer").value, 1.1));
        c.peakResetMult = Math.max(1.2, toNum(document.getElementById("rl-peak-reset").value, 5.0));
        c.maxRecoveryFrac = clamp(toNum(document.getElementById("rl-rec-frac").value, 0.25), 0.01, 1.0);
        c.betLeadMs = Math.max(500, parseInt(document.getElementById("rl-lead-ms").value, 10) || 6000);
        const rawDelay = Math.max(50, parseInt(document.getElementById("rl-delay").value, 10) || 250);
        bot.savedDelayMs = rawDelay;
        c.delayMs = bot.flashMode ? CONFIG.flashDelayMs : rawDelay;
        c.targetMin = clamp(toNum(document.getElementById("rl-cmin").value, 1.35), CONFIG.targetFloor, CONFIG.targetCeil);
        c.targetMax = clamp(toNum(document.getElementById("rl-cmax").value, 2.2), c.targetMin, CONFIG.targetCeil);
        c.stopOnWin = !!document.getElementById("rl-stop-win").checked;
        c.targetProfitOn = !!document.getElementById("rl-tp-on").checked;
        c.targetProfitVal = Math.max(0, toNum(document.getElementById("rl-tp-val").value, 0));
        c.stopLossOn = !!document.getElementById("rl-sl-on").checked;
        c.stopLossVal = Math.max(0, toNum(document.getElementById("rl-sl-val").value, 0));
    }

    function applyPanelLayout(panel) {
        if (!panel) return;
        if (bot.fullScreenMode || window.innerWidth <= 640) {
            panel.classList.add("is-full");
            panel.style.left = "0";
            panel.style.top = "0";
            panel.style.right = "0";
            panel.style.bottom = "0";
            panel.style.width = "100vw";
            panel.style.height = "100dvh";
        } else {
            panel.classList.remove("is-full");
            panel.style.left = "auto";
            panel.style.top = "16px";
            panel.style.right = "16px";
            panel.style.bottom = "auto";
            panel.style.width = "480px";
            panel.style.height = "min(740px, calc(100vh - 32px))";
        }
    }

    function bindDrag(panel, handle) {
        let active = false, dx = 0, dy = 0;
        const onStart = e => {
            if (panel.classList.contains("is-full")) return;
            if (e.target && e.target.tagName === "BUTTON") return;
            const pt = e.touches ? e.touches[0] : e;
            const rect = panel.getBoundingClientRect();
            active = true;
            dx = pt.clientX - rect.left;
            dy = pt.clientY - rect.top;
        };
        const onMove = e => {
            if (!active) return;
            const pt = e.touches ? e.touches[0] : e;
            panel.style.left = Math.max(4, pt.clientX - dx) + "px";
            panel.style.top = Math.max(4, pt.clientY - dy) + "px";
            panel.style.right = "auto";
            panel.style.bottom = "auto";
        };
        const onEnd = () => { active = false; };
        handle.addEventListener("mousedown", onStart);
        handle.addEventListener("touchstart", onStart, { passive: true });
        document.addEventListener("mousemove", onMove);
        document.addEventListener("touchmove", onMove, { passive: true });
        document.addEventListener("mouseup", onEnd);
        document.addEventListener("touchend", onEnd);
    }

    function createUI() {
        const old = document.getElementById("BotConsole");
        if (old) old.remove();

        if (!document.getElementById("m3-lunar-style")) {
            const st = document.createElement("style");
            st.id = "m3-lunar-style";
            st.textContent = `
                #BotConsole.m3-panel { --bg:#F4F6FA; --surface:#FFFFFF; --surface-2:#EEF2FF; --border:#DCE2EC; --text:#0F172A; --muted:#475569; --hdr:#1E293B; --hdr-text:#F8FAFC; --accent:#4F46E5; --accent-soft:#EEF2FF; --live-bg:linear-gradient(135deg,#FFFFFF 0%,#EEF2FF 100%); --live-border:#C7D2FE; --input-bg:#FFFFFF; position:fixed; inset:0; width:100vw; height:100dvh; max-width:none; display:flex; flex-direction:column; background:var(--bg); color:var(--text); border:none; border-radius:0; font-family:Roboto,"Google Sans",Inter,system-ui,sans-serif; font-size:12px; z-index:999999; box-shadow:0 12px 36px rgba(15,23,42,.22); overflow:hidden; touch-action:manipulation; }
                #BotConsole.m3-panel[data-theme="dark"] { --bg:#111318; --surface:#1A1D24; --surface-2:#232832; --border:#2E3440; --text:#E6EAF2; --muted:#9AA4B8; --hdr:#161920; --hdr-text:#F1F5F9; --accent:#60A5FA; --accent-soft:#1E293B; --live-bg:linear-gradient(135deg,#1A1D24 0%,#1E2634 100%); --live-border:#2E3B52; --input-bg:#111318; }
                #BotConsole.m3-panel[data-theme="blue"] { --bg:#EBF2FA; --surface:#FFFFFF; --surface-2:#DCE8F7; --border:#B8CCE4; --text:#0B1F3A; --muted:#35527A; --hdr:#0F3D75; --hdr-text:#F8FAFC; --accent:#005FB8; --accent-soft:#DCE8F7; --live-bg:linear-gradient(135deg,#FFFFFF 0%,#DCE8F7 100%); --live-border:#9EC0E6; --input-bg:#FFFFFF; }
                #BotConsole.m3-panel:not(.is-full) { border:1px solid var(--border); border-radius:10px; }
                .m3-topappbar { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:10px 14px; background:var(--hdr); color:var(--hdr-text); border-bottom:1px solid rgba(255,255,255,.1); cursor:move; user-select:none; flex-shrink:0; }
                .m3-app-left { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; }
                .m3-title { color:var(--hdr-text); font-weight:700; font-size:13px; letter-spacing:.2px; }
                .m3-status { font-size:11px; font-weight:700; }
                .m3-meta-tag { color:rgba(248,250,252,.78); font-size:11px; }
                .m3-app-right { display:flex; align-items:center; gap:6px; flex-shrink:0; }
                .m3-chip { display:none; padding:3px 8px; border-radius:6px; font-size:10.5px; font-weight:700; white-space:nowrap; }
                .m3-chip.show { display:inline-flex; align-items:center; }
                .m3-chip.warn { background:#FEF3C7; color:#92400E; border:1px solid #F59E0B; }
                .m3-icon-btn { min-width:36px; height:32px; padding:0 10px; background:rgba(255,255,255,.14); color:var(--hdr-text); border:1px solid rgba(255,255,255,.22); border-radius:7px; font-size:11px; font-weight:600; cursor:pointer; }
                .m3-snackbar { position:fixed; left:50%; bottom:20px; transform:translate(-50%,16px); opacity:0; pointer-events:none; padding:10px 18px; border-radius:8px; font-size:12px; font-weight:600; z-index:1000000; transition:opacity .18s ease, transform .18s ease; white-space:nowrap; box-shadow:0 8px 24px rgba(15,23,42,.25); }
                .m3-snackbar.show { opacity:1; transform:translate(-50%,0); }
                .m3-snackbar.ok { background:#065F46; color:#ECFDF5; border:1px solid #10B981; }
                .m3-snackbar.err { background:#991B1B; color:#FEF2F2; border:1px solid #EF4444; }
                .m3-snackbar.info { background:#1E293B; color:#F8FAFC; border:1px solid #60A5FA; }
                .m3-tabs { display:flex; background:var(--surface); border-bottom:1px solid var(--border); flex-shrink:0; }
                .m3-tabs button { flex:1; height:42px; background:none; border:none; color:var(--muted); font-weight:600; font-size:12.5px; cursor:pointer; position:relative; }
                .m3-tabs button.active { color:var(--accent); background:var(--accent-soft); }
                .m3-tabs button.active::after { content:""; position:absolute; left:0; right:0; bottom:0; height:3px; background:var(--accent); }
                #bot-body { flex:1; min-height:0; display:flex; flex-direction:column; overflow:hidden; }
                .m3-page { flex:1; min-height:0; display:flex; flex-direction:column; gap:10px; overflow-y:auto; -webkit-overflow-scrolling:touch; padding:12px; }
                .m3-card { background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:11px 13px; flex-shrink:0; box-shadow:0 1px 2px rgba(15,23,42,.04); }
                .m3-live-card { padding:15px 16px; background:var(--live-bg); border-color:var(--live-border); }
                .m3-live-top { display:flex; align-items:center; justify-content:space-between; gap:12px; }
                .m3-mult { font-size:34px; font-weight:800; letter-spacing:.2px; font-variant-numeric:tabular-nums; line-height:1.05; }
                .m3-mult.live { color:#0D9488; }
                .m3-mult.crash { color:#DC2626; }
                .m3-mult.wait { color:var(--accent); }
                .m3-live-meta { display:flex; flex-direction:column; align-items:flex-end; gap:3px; font-size:11.5px; color:var(--muted); font-weight:600; }
                .m3-strip { display:flex; gap:6px; overflow-x:auto; margin-top:12px; padding-top:10px; border-top:1px solid var(--border); }
                .m3-cp { padding:4px 9px; border-radius:6px; font-size:11px; font-weight:700; white-space:nowrap; font-variant-numeric:tabular-nums; }
                .m3-cp.hi { background:#DCFCE7; color:#15803D; border:1px solid #86EFAC; }
                .m3-cp.mid { background:#E0E7FF; color:#4338CA; border:1px solid #A5B4FC; }
                .m3-cp.lo { background:#FEE2E2; color:#B91C1C; border:1px solid #FCA5A5; }
                .m3-kpi { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px 16px; font-size:11.5px; }
                .m3-kpi > div { display:flex; justify-content:space-between; gap:8px; }
                .m3-kpi span { color:var(--muted); }
                .m3-kpi b { color:var(--text); font-variant-numeric:tabular-nums; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
                .m3-toggles { display:flex; align-items:center; justify-content:space-between; gap:12px; }
                .m3-toggles label { display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12px; font-weight:600; color:var(--text); }
                .m3-toggles input[type="checkbox"] { width:18px; height:18px; accent-color:var(--accent); }
                .m3-btn-row { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:8px; flex-shrink:0; }
                .m3-btn { height:40px; border:none; border-radius:8px; font-weight:700; font-size:12px; cursor:pointer; transition:filter .12s ease; }
                .m3-btn:active { filter:brightness(.94); }
                .m3-btn:disabled { opacity:.42; cursor:not-allowed; }
                .m3-filled-ok { background:#0D9488; color:#FFFFFF; }
                .m3-tonal-warn { background:#FEF3C7; color:#92400E; border:1px solid #FCD34D; }
                .m3-filled-err { background:#DC2626; color:#FFFFFF; }
                .m3-filled-pri { background:var(--accent); color:#FFFFFF; }
                .m3-tonal-sec { background:var(--hdr); color:var(--hdr-text); }
                .m3-outlined { width:100%; height:36px; background:var(--surface); color:var(--accent); border:1px solid var(--accent); border-radius:8px; font-weight:700; font-size:12px; cursor:pointer; flex-shrink:0; }
                .m3-outlined:disabled { opacity:.4; cursor:not-allowed; border-color:var(--border); color:var(--muted); }
                .m3-log-card { flex:1; min-height:190px; display:flex; flex-direction:column; background:var(--surface); border:1px solid var(--border); border-radius:10px; overflow:hidden; }
                .m3-log-hdr, .m3-log-row { display:grid; grid-template-columns:minmax(26px,34px) minmax(40px,50px) minmax(56px,72px) minmax(44px,56px) minmax(0,1fr); gap:6px; padding:7px 10px; font-size:11px; font-variant-numeric:tabular-nums; align-items:center; }
                .m3-log-hdr { background:var(--surface-2); color:var(--muted); font-weight:700; border-bottom:1px solid var(--border); flex-shrink:0; }
                .m3-log { flex:1; min-height:0; overflow-y:auto; -webkit-overflow-scrolling:touch; }
                .m3-log-row { border-bottom:1px solid var(--border); }
                .m3-log-row span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
                .m3-log-row .c-res, .m3-log-hdr span:last-child { text-align:right; }
                .m3-log-row.win { color:#15803D; background:rgba(21,128,61,.08); font-weight:600; }
                .m3-log-row.loss { color:#DC2626; background:rgba(220,38,38,.08); font-weight:600; }
                .m3-log-row.info { color:var(--muted); }
                .m3-section { color:var(--muted); font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.5px; margin:2px 0; }
                .m3-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
                .m3-field { display:flex; flex-direction:column; gap:4px; color:var(--muted); font-size:11px; font-weight:600; }
                .m3-field input, .m3-field select { width:100%; box-sizing:border-box; height:40px; background:var(--input-bg); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:0 11px; font-size:13px; }
                .m3-field input:focus, .m3-field select:focus { outline:none; border-color:var(--accent); }
                .m3-checks { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
                .m3-check-row { display:flex; align-items:center; gap:8px; background:var(--surface); border:1px solid var(--border); border-radius:8px; padding:8px 10px; font-size:12px; color:var(--text); }
                .m3-check-row input[type="checkbox"] { width:18px; height:18px; accent-color:var(--accent); }
                .m3-check-row input[type="number"] { width:76px; margin-left:auto; height:34px; background:var(--input-bg); color:var(--text); border:1px solid var(--border); border-radius:7px; padding:0 8px; font-size:12px; }
                .m3-lic-row { display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; font-size:12px; }
                .m3-lic-badge { padding:3px 9px; border-radius:6px; font-size:10.5px; font-weight:700; }
                .m3-lic-badge.ok { background:#DCFCE7; color:#15803D; }
                .m3-lic-badge.err { background:#FEE2E2; color:#B91C1C; }
                .m3-lic-badge.idle { background:var(--surface-2); color:var(--muted); }
                @media (max-width:640px) {
                    .m3-grid, .m3-checks { grid-template-columns:1fr; }
                    .m3-log-hdr, .m3-log-row { grid-template-columns:26px 42px 56px 46px minmax(0,1fr); gap:4px; padding:6px 8px; font-size:10.5px; }
                }
            `;
            (document.head || document.body).appendChild(st);
        }

        loadConfig();
        const c = bot.cfg;

        const panel = document.createElement("div");
        panel.id = "BotConsole";
        panel.className = "m3-panel";
        panel.innerHTML = `
            <div class="m3-topappbar" id="botHeader">
                <div class="m3-app-left">
                    <span class="m3-title">Orion X Lunar Crash</span>
                    <span id="botStatus" class="m3-status" style="color:#FCA5A5;">STOP</span>
                    <span class="m3-meta-tag">PCT</span>
                    <span id="rl-user-tag" class="m3-meta-tag">NO-USER</span>
                </div>
                <div class="m3-app-right">
                    <span id="oxl-hdr-note" class="m3-chip"></span>
                    <button id="btn-layout" class="m3-icon-btn" type="button">WIN</button>
                    <button id="btn-minimize" class="m3-icon-btn" type="button">_</button>
                </div>
            </div>
            <div id="oxl-toast" class="m3-snackbar"></div>
            <div id="bot-body">
                <div class="m3-tabs">
                    <button id="oxl-tab-main" class="active" type="button">Main</button>
                    <button id="oxl-tab-cfg" type="button">Config</button>
                    <button id="oxl-tab-acc" type="button">Account</button>
                </div>
                <div class="m3-page" id="oxl-page-main">
                    <div class="m3-card m3-live-card">
                        <div class="m3-live-top">
                            <span id="oxl-live-mult" class="m3-mult wait">1.00x</span>
                            <div class="m3-live-meta">
                                <span id="oxl-round-state">WAIT</span>
                                <span id="oxl-next-cd">idle</span>
                            </div>
                        </div>
                        <div id="oxl-crash-strip" class="m3-strip"></div>
                    </div>
                    <div class="m3-card m3-kpi">
                        <div><span>Bal</span><b id="st-balance">0.00000000</b></div>
                        <div><span>Wager</span><b id="st-wagered">0.00000000</b></div>
                        <div><span>Profit</span><b id="st-profit">+0.00000000</b></div>
                        <div><span>Cycle</span><b id="st-cycle">+0.00000000</b></div>
                        <div><span>Next</span><b id="st-nextbet">0.00000000</b></div>
                        <div><span>Streak</span><b id="st-streak">W:0 L:0</b></div>
                        <div><span>W/L</span><b id="st-wl">0/0</b></div>
                        <div><span>Speed</span><b id="st-speed">0.0 b/s</b></div>
                    </div>
                    <div class="m3-card m3-toggles">
                        <label><input id="rl-stop-win" type="checkbox" ${c.stopOnWin ? "checked" : ""}> Stop on Win</label>
                        <label><input id="oxl-flash-mode" type="checkbox" ${bot.flashMode ? "checked" : ""}> Flash Mode</label>
                    </div>
                    <div class="m3-btn-row">
                        <button id="p-start" class="m3-btn m3-filled-ok" type="button">START</button>
                        <button id="p-pause" class="m3-btn m3-tonal-warn" type="button" disabled>PAUSE</button>
                        <button id="p-stop" class="m3-btn m3-filled-err" type="button" disabled>STOP</button>
                        <button id="p-login" class="m3-btn m3-filled-pri" type="button">SYNC</button>
                    </div>
                    <button id="oxl-cashout-now" class="m3-outlined" type="button" disabled>CASHOUT MANUAL</button>
                    <div class="m3-log-card">
                        <div class="m3-log-hdr">
                            <span>No</span><span>Rule</span><span>Bet</span><span>Target</span><span>Result</span>
                        </div>
                        <div class="m3-log" id="p-logs"></div>
                    </div>
                </div>
                <div class="m3-page" id="oxl-page-cfg" style="display:none;">
                    <div class="m3-section">Crash Config</div>
                    <div class="m3-grid">
                        <label class="m3-field">Base Stake % <input id="rl-stake-pct" type="number" step="0.05" value="${c.baseStakePct}"></label>
                        <label class="m3-field">Target Min x <input id="rl-cmin" type="number" step="0.05" value="${c.targetMin}"></label>
                        <label class="m3-field">Target Max x <input id="rl-cmax" type="number" step="0.05" value="${c.targetMax}"></label>
                        <label class="m3-field">Buffer <input id="rl-buffer" type="number" step="0.05" value="${c.bufferVal}"></label>
                        <label class="m3-field">Peak Reset x <input id="rl-peak-reset" type="number" step="0.5" value="${c.peakResetMult}"></label>
                        <label class="m3-field">Max Recov Frac <input id="rl-rec-frac" type="number" step="0.05" value="${c.maxRecoveryFrac}"></label>
                        <label class="m3-field">Bet Lead (ms) <input id="rl-lead-ms" type="number" step="500" value="${c.betLeadMs}"></label>
                        <label class="m3-field">Poll (ms) <input id="rl-delay" type="number" step="100" value="${bot.savedDelayMs}"></label>
                    </div>
                    <div class="m3-card m3-toggles">
                        <label><input id="rl-use-pct" type="checkbox" ${c.usePctStake ? "checked" : ""}> Stake by Balance %</label>
                    </div>
                    <div class="m3-section">Target Profit & Stop Loss</div>
                    <div class="m3-checks">
                        <div class="m3-check-row"><input id="rl-tp-on" type="checkbox" ${c.targetProfitOn ? "checked" : ""}><label for="rl-tp-on">Target Profit</label><input id="rl-tp-val" type="number" step="0.01" value="${c.targetProfitVal}"></div>
                        <div class="m3-check-row"><input id="rl-sl-on" type="checkbox" ${c.stopLossOn ? "checked" : ""}><label for="rl-sl-on">Stop Loss</label><input id="rl-sl-val" type="number" step="0.01" value="${c.stopLossVal}"></div>
                    </div>
                    <button id="rl-save" class="m3-btn m3-tonal-sec" type="button">SAVE SETTINGS</button>
                </div>
                <div class="m3-page" id="oxl-page-acc" style="display:none;">
                    <div class="m3-section">Appearance</div>
                    <div class="m3-card">
                        <label class="m3-field">Theme
                            <select id="acc-theme">
                                <option value="light">Light</option>
                                <option value="dark">Dark</option>
                                <option value="blue">Blue</option>
                            </select>
                        </label>
                    </div>
                    <div class="m3-section">API & Currency</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">Token <input id="p-token" type="password" placeholder="x-access-token"></label>
                            <label class="m3-field">Currency <select id="p-currency"><option value="usdt">USDT</option></select></label>
                        </div>
                        <div class="m3-lic-row" style="margin-top:10px;margin-bottom:0;">
                            <span>User: <b id="acc-user-val">Not synced</b></span>
                            <button id="acc-sync-btn" class="m3-btn m3-filled-pri" type="button" style="padding:0 14px;height:34px;">VALIDATE & SYNC</button>
                        </div>
                    </div>
                    <div class="m3-section">License Check</div>
                    <div class="m3-card">
                        <div class="m3-lic-row">
                            <span>Status</span>
                            <span id="acc-lic-status" class="m3-lic-badge idle">UNVERIFIED</span>
                        </div>
                        <div class="m3-lic-row">
                            <span id="acc-lic-exp" style="color:var(--muted);font-size:11px;">Exp: -</span>
                        </div>
                        <label class="m3-field" style="margin-bottom:10px;">License Key
                            <input id="acc-license-key" type="text" placeholder="Enter license key" value="${bot.licenseKey}">
                        </label>
                        <button id="acc-verify-lic" class="m3-btn m3-tonal-sec" type="button" style="width:100%;">VERIFY LICENSE</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(panel);
        applyTheme(panel);
        applyPanelLayout(panel);
        updateLicenseBadge();

        const themeSel = document.getElementById("acc-theme");
        if (themeSel) {
            themeSel.onchange = () => {
                bot.theme = themeSel.value;
                applyTheme(panel);
                saveConfig(false);
                showToast("Theme: " + bot.theme, "info");
            };
        }

        const layoutBtn = document.getElementById("btn-layout");
        layoutBtn.textContent = bot.fullScreenMode ? "WIN" : "FULL";
        layoutBtn.onclick = () => {
            bot.fullScreenMode = !bot.fullScreenMode;
            layoutBtn.textContent = bot.fullScreenMode ? "WIN" : "FULL";
            applyPanelLayout(panel);
            saveConfig(false);
        };
        window.addEventListener("resize", () => applyPanelLayout(panel));

        bindDrag(panel, document.getElementById("botHeader"));
        document.getElementById("btn-minimize").onclick = () => {
            const body = document.getElementById("bot-body");
            if (!body) return;
            const hidden = body.style.display === "none";
            body.style.display = hidden ? "flex" : "none";
            if (!hidden) {
                panel.style.height = "auto";
                panel.style.bottom = "auto";
            } else {
                applyPanelLayout(panel);
            }
        };

        const tabs = [
            { btn: document.getElementById("oxl-tab-main"), page: document.getElementById("oxl-page-main") },
            { btn: document.getElementById("oxl-tab-cfg"), page: document.getElementById("oxl-page-cfg") },
            { btn: document.getElementById("oxl-tab-acc"), page: document.getElementById("oxl-page-acc") }
        ];
        tabs.forEach(t => {
            t.btn.onclick = () => {
                tabs.forEach(x => {
                    x.btn.classList.toggle("active", x === t);
                    x.page.style.display = x === t ? "flex" : "none";
                });
                if (t.page.id === "oxl-page-main") updateLiveScoreUI();
            };
        });

        document.getElementById("rl-stop-win").onchange = () => {
            bot.cfg.stopOnWin = !!document.getElementById("rl-stop-win").checked;
            saveConfig(false);
        };

        document.getElementById("oxl-flash-mode").onchange = () => {
            bot.flashMode = !!document.getElementById("oxl-flash-mode").checked;
            bot.cfg.delayMs = bot.flashMode ? CONFIG.flashDelayMs : bot.savedDelayMs;
            saveConfig(false);
            showToast(bot.flashMode ? "Flash Mode ON" : "Flash Mode OFF", "info");
        };

        document.getElementById("oxl-cashout-now").onclick = async () => {
            if (!bot.activeBet || bot.roundSettled) return;
            const res = await sendCrashCashout();
            const co = res && res.data && res.data.multiplayerCrashCashout;
            if (co) {
                const mult = parseFloat(co.payoutMultiplier) || bot.lastLiveMult || bot.activeBet.target;
                bot.roundStatus = "CASHOUT";
                finalizeCrashRound(true, mult, mult);
            }
        };

        const tokInput = document.getElementById("p-token");
        const savedTok = getAuthToken();
        if (savedTok && tokInput) tokInput.value = savedTok;

        const curSel = document.getElementById("p-currency");
        if (curSel) {
            curSel.onchange = async () => {
                bot.selectedCurrency = curSel.value;
                if (!hasActiveLicense()) {
                    showToast("License required", "err");
                    return;
                }
                await syncUserInfo();
                updateStatsDisplay();
            };
        }

        document.getElementById("rl-save").onclick = () => {
            readFormToConfig();
            saveConfig(true);
            bot.cfg.currentBet = getPctBaseStake();
            updateStatsDisplay();
        };

        const validateAndSync = async () => {
            const ok = await verifyLicense();
            if (!ok) {
                bot.stakeUser = "";
                bot.realBalance = 0;
                if (!bot.isDemo) bot.dirtyBalance = 0;
                updateStatsDisplay();
                return false;
            }
            const t = tokInput ? tokInput.value.trim() : "";
            if (t.length >= 10) saveToken(t);
            await syncUserInfo();
            await updateFiatRatesOnce();
            await fetchCrashHistory();
            updateStatsDisplay();
            showToast("Validated & synced", "ok");
            return true;
        };

        document.getElementById("p-login").onclick = validateAndSync;
        document.getElementById("acc-sync-btn").onclick = validateAndSync;
        document.getElementById("acc-verify-lic").onclick = async () => {
            const ok = await verifyLicense();
            if (ok) showToast("License valid", "ok");
        };

        document.getElementById("p-start").onclick = async () => {
            if (bot.isRunning && !bot.isPaused) {
                setHeaderNote("already start", "warn");
                showToast("Bot already start", "info");
                return;
            }
            const licOk = await verifyLicense();
            if (!licOk) {
                stopBotNow("license required");
                return;
            }
            if (bot.roundInProgress) {
                setHeaderNote("already start", "warn");
            }
            readFormToConfig();
            saveConfig(false);
            const b = bot.cfg;
            b.cycleProfit = 0;
            b.lossAkumulasi = 0;
            b.lossStreak = 0;
            b.lastLossAmount = 0;
            bot.roundSeq = 0;
            bot.activeBet = null;
            bot.betPlacedThisRound = false;
            bot.roundSettled = false;

            const t = tokInput ? tokInput.value.trim() : "";
            if (t.length >= 10) saveToken(t);
            const bal = await fetchCurrentBalance();
            b.currentBet = getPctBaseStake();
            bot.stats = {
                bets: 0, wins: 0, losses: 0, wagered: 0, profit: 0,
                startBal: bal, currentBal: bal, winStreak: 0, lossStreak: 0
            };
            bot.startTime = Date.now();
            bot.isRunning = true;
            bot.isPaused = false;
            toggleStartStop(true);
            await fetchCrashHistory();
            connectCrashWS();
            const pollMs = bot.flashMode ? 1200 : Math.max(1500, b.delayMs * 6);
            bot.pollTimer = setInterval(() => {
                if (bot.isRunning && !bot.isPaused) fetchCrashHistory();
            }, pollMs);
            if (!bot.roundInProgress) {
                placeCrashRoundBet();
            }
        };

        document.getElementById("p-pause").onclick = () => {
            if (!bot.isRunning) return;
            bot.isPaused = !bot.isPaused;
            if (bot.isPaused) setHeaderNote("paused", "warn");
            else setHeaderNote("");
            toggleStartStop(true);
        };

        document.getElementById("p-stop").onclick = () => {
            stopBotNow("manual");
        };

        updateStatsDisplay();
        if (savedTok && hasActiveLicense()) {
            syncUserInfo().then(async () => {
                await fetchCrashHistory();
                updateStatsDisplay();
            });
        } else {
            fetchCrashHistory();
        }
    }

    createUI();
})();
