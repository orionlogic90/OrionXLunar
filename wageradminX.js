(function () {
    const CONFIG = {
        graphqlUrl: window.location.origin + "/_api/graphql",
        apiUrl: window.location.origin + "/_api",
        lockdownToken: "s5MNWtjTM5TvCMkAzxov",
        defaultCurrency: "usdt",
        storageKey: "orion_x_wager_machine_m3_v5",
        rateLimitCooldownMs: 2500,
        rateLimitPollMs: 80,
        uiTimerMs: 250,
        stepDelayMs: 25,
        minStepDelayMs: 10,
        maxLogs: 80,
        maxChartPoints: 140,
        minStakeFloor: 1e-8,
        endpoints: {
            active: "/casino/active-bet/blackjack",
            bet: "/casino/blackjack/bet",
            next: "/casino/blackjack/next"
        }
    };

    const DICE_ROLL_MUTATION = `mutation DiceRoll($amount: Float!, $target: Float!, $condition: CasinoGameDiceConditionEnum!, $currency: CurrencyEnum!, $identifier: String) {
  diceRoll(amount: $amount, target: $target, condition: $condition, currency: $currency, identifier: $identifier) {
    id
    amount
    payout
    payoutMultiplier
    currency
    state {
      ... on CasinoGameDice {
        result
        target
        condition
      }
    }
  }
}`;

    const PAIRS_TABLE = [
        [1, 1, 1, 1, 1, 1, 0, 0, 0, 0],
        [1, 1, 1, 1, 1, 1, 0, 0, 0, 0],
        [0, 0, 0, 1, 1, 0, 0, 0, 0, 0],
        [2, 2, 2, 2, 2, 2, 2, 2, 0, 0],
        [1, 1, 1, 1, 1, 0, 0, 0, 0, 0],
        [1, 1, 1, 1, 1, 1, 0, 0, 0, 0],
        [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
        [1, 1, 1, 1, 1, 0, 1, 1, 0, 0],
        [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]
    ];

    const SOFT_TABLE = [
        ["H", "H", "H", "H", "D", "H", "H", "H", "H", "H"],
        ["H", "H", "H", "D", "D", "H", "H", "H", "H", "H"],
        ["H", "H", "H", "D", "D", "H", "H", "H", "H", "H"],
        ["H", "H", "D", "D", "D", "H", "H", "H", "H", "H"],
        ["H", "D", "D", "D", "D", "H", "H", "H", "H", "H"],
        ["S", "Ds", "Ds", "Ds", "Ds", "S", "S", "H", "H", "H"],
        ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"],
        ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"]
    ];

    const HARD_TABLE = [
        ["H", "H", "H", "H", "H", "H", "H", "H", "H", "H"],
        ["H", "D", "D", "D", "D", "H", "H", "H", "H", "H"],
        ["D", "D", "D", "D", "D", "D", "D", "D", "H", "H"],
        ["D", "D", "D", "D", "D", "D", "D", "D", "D", "H"],
        ["H", "H", "S", "S", "S", "H", "H", "H", "H", "H"],
        ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"],
        ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"],
        ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"],
        ["S", "S", "S", "S", "S", "H", "H", "H", "H", "H"],
        ["S", "S", "S", "S", "S", "S", "S", "S", "S", "S"]
    ];

    const state = {
        isRunning: false,
        isPaused: false,
        busy: false,
        rateLimitUntil: 0,
        phase: "BURN_DICE",
        flashMode: true,
        fullScreenMode: true,
        theme: "dark",
        selectedCurrency: CONFIG.defaultCurrency,
        stakeUser: "",
        realBalance: 0,
        flashBalance: 1000,
        sessionStartBalance: 0,
        profitHistory: [0],
        startTime: 0,
        elapsedMs: 0,
        loopTimer: null,
        timerId: null,
        toastTimer: null,
        seq: 0,
        bjHandsInCycle: 0,
        bjCurrentBet: 0.005,
        bjCurrentGame: null,
        lossStreak: 0,
        winStreak: 0,
        lastRoll: "-",
        stats: {
            rolls: 0,
            diceBurns: 0,
            bjHands: 0,
            wagered: 0,
            profit: 0
        },
        cfg: {
            flashBalance: 1000,
            burnChance: 99.98,
            burnBaseBet: 0.001,
            triggerLossPct: 1.0,
            stepDelayMs: CONFIG.stepDelayMs,
            bjStrategy: "martingale",
            bjPolicy: "basic",
            bjBaseBet: 0.005,
            bjMaxBet: 0.05,
            bjLossMult: 2.0,
            bjMaxHands: 20
        }
    };

    let logQueue = [];
    let logRaf = null;
    let chartRaf = null;

    function num(v, d) {
        const n = Number(v);
        return Number.isFinite(n) ? n : d;
    }

    function clamp(x, lo, hi) {
        return Math.max(lo, Math.min(hi, x));
    }

    function activeBalance() {
        return state.flashMode ? Math.max(0, state.flashBalance) : Math.max(0, state.realBalance);
    }

    function adjustActiveBalance(delta) {
        if (state.flashMode) {
            state.flashBalance = Math.max(0, Number((state.flashBalance + delta).toFixed(8)));
        } else {
            state.realBalance = Math.max(0, Number((state.realBalance + delta).toFixed(8)));
        }
    }

    function randId(len = 21) {
        const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
        let out = "";
        for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
        return out;
    }

    function getToken() {
        const el = document.getElementById("owm-token");
        if (el && el.value.trim().length >= 10) return el.value.trim();
        return (localStorage.getItem("apitoken") || localStorage.getItem("orion_token") || "").trim();
    }

    function saveToken(tok) {
        if (!tok) return;
        try {
            localStorage.setItem("apitoken", tok);
            localStorage.setItem("orion_token", tok);
        } catch (_) {}
    }

    function showToast(msg, tone) {
        const el = document.getElementById("owm-toast");
        if (!el) return;
        el.textContent = msg;
        el.className = "m3-snackbar show " + (tone || "info");
        if (state.toastTimer) clearTimeout(state.toastTimer);
        state.toastTimer = setTimeout(() => {
            el.className = "m3-snackbar";
        }, 2000);
    }

    function loadCfg() {
        try {
            const raw = localStorage.getItem(CONFIG.storageKey);
            if (!raw) return;
            const p = JSON.parse(raw);
            if (typeof p.flashMode === "boolean") state.flashMode = p.flashMode;
            if (typeof p.fullScreenMode === "boolean") state.fullScreenMode = p.fullScreenMode;
            if (typeof p.theme === "string" && ["light", "dark", "blue"].includes(p.theme)) state.theme = p.theme;
            if (typeof p.currency === "string") state.selectedCurrency = p.currency.toLowerCase();
            if (p.cfg) {
                state.cfg.flashBalance = Math.max(0, num(p.cfg.flashBalance, 1000));
                state.flashBalance = state.cfg.flashBalance;
                state.cfg.burnChance = Math.min(99.98, Math.max(0.01, num(p.cfg.burnChance, 99.98)));
                state.cfg.burnBaseBet = Math.max(CONFIG.minStakeFloor, num(p.cfg.burnBaseBet, 0.001));
                state.cfg.triggerLossPct = Math.max(0.05, num(p.cfg.triggerLossPct, 1.0));
                state.cfg.stepDelayMs = Math.max(CONFIG.minStepDelayMs, Math.floor(num(p.cfg.stepDelayMs, CONFIG.stepDelayMs)));
                state.cfg.bjStrategy = p.cfg.bjStrategy === "flat" ? "flat" : "martingale";
                state.cfg.bjPolicy = p.cfg.bjPolicy === "stand17" ? "stand17" : "basic";
                state.cfg.bjBaseBet = Math.max(CONFIG.minStakeFloor, num(p.cfg.bjBaseBet, 0.005));
                state.cfg.bjMaxBet = Math.max(state.cfg.bjBaseBet, num(p.cfg.bjMaxBet, 0.05));
                state.cfg.bjLossMult = Math.max(1.0, num(p.cfg.bjLossMult, 2.0));
                state.cfg.bjMaxHands = Math.max(1, Math.floor(num(p.cfg.bjMaxHands, 20)));
                state.bjCurrentBet = state.cfg.bjBaseBet;
            }
        } catch (_) {}
    }

    function saveCfg(notify) {
        try {
            localStorage.setItem(CONFIG.storageKey, JSON.stringify({
                flashMode: state.flashMode,
                fullScreenMode: state.fullScreenMode,
                theme: state.theme,
                currency: state.selectedCurrency,
                cfg: state.cfg
            }));
            if (notify) showToast("Settings saved", "ok");
        } catch (_) {
            if (notify) showToast("Save failed", "err");
        }
    }

    function isRateLimited(status, json) {
        if (status === 429 || status === 503) return true;
        const msg = String((json && (json.error || json.message || (json.errors && json.errors[0] && json.errors[0].message))) || "").toLowerCase();
        return msg.includes("rate") || msg.includes("limit") || msg.includes("too many") || msg.includes("slow");
    }

    async function gql(query, variables) {
        const token = getToken();
        const res = await fetch(CONFIG.graphqlUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "x-access-token": token
            },
            body: JSON.stringify({ query, variables })
        });
        const txt = await res.text();
        let json = null;
        try { json = JSON.parse(txt); } catch (_) { json = { message: txt }; }
        if (isRateLimited(res.status, json)) state.rateLimitUntil = Date.now() + CONFIG.rateLimitCooldownMs;
        return { ok: res.ok, status: res.status, json };
    }

    async function postBlackjack(endpointPath, bodyObj, fieldName) {
        const token = getToken();
        const res = await fetch(CONFIG.apiUrl + endpointPath, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-access-token": token,
                "x-lockdown-token": CONFIG.lockdownToken
            },
            body: JSON.stringify(bodyObj)
        });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = { message: text }; }
        if (isRateLimited(res.status, json)) {
            state.rateLimitUntil = Date.now() + CONFIG.rateLimitCooldownMs;
            return { ok: false, rateLimited: true, status: res.status, json };
        }
        if (json && Array.isArray(json.errors) && json.errors.length > 0) {
            return { ok: false, status: res.status, error: String(json.errors[0].message || "API error"), json };
        }
        const game = fieldName ? (json && json[fieldName]) : (json && json.user && json.user.activeCasinoBet);
        return { ok: res.ok && Boolean(game), status: res.status, game, json };
    }

    function cardRankValue(rank) {
        if (rank === "A") return 11;
        if (["K", "Q", "J", "10", "T"].includes(String(rank).toUpperCase())) return 10;
        return num(rank, 0);
    }

    function evaluateHand(cards) {
        const list = Array.isArray(cards) ? cards : [];
        let total = 0;
        let aces = 0;
        for (const c of list) {
            const raw = typeof c === "object" && c !== null ? (c.rank || c.value || c.card || "") : c;
            const s = String(raw).replace(/[^AKQJT0-9]/gi, "").toUpperCase();
            const r = s.startsWith("10") ? "10" : s.slice(0, 1);
            if (r === "A") { aces++; total += 11; }
            else total += cardRankValue(r);
        }
        let soft = aces > 0;
        while (total > 21 && aces > 0) { total -= 10; aces--; soft = aces > 0; }
        return { total, soft };
    }

    function getActivePlayerHand(gameState) {
        const hands = (gameState && gameState.player) || [];
        for (const h of hands) {
            const hist = (h && h.actions) || [];
            const done = hist.includes("bust") || (hist.length > 0 && hist[hist.length - 1] === "stand");
            if (!done) return h;
        }
        return hands[0] || null;
    }

    function chooseAction(hand, dealerUp, available) {
        const cards = (hand && hand.cards) || [];
        if (!cards.length) return "stand";
        const ev = evaluateHand(cards);
        if (state.cfg.bjPolicy === "stand17") return ev.total < 17 ? "hit" : "stand";
        const up = cardRankValue(dealerUp);
        const col = clamp(up, 2, 11) - 2;
        const canDouble = available.includes("double") && cards.length === 2;
        const canSplit = available.includes("split") && cards.length === 2;
        if (canSplit) {
            const r0 = cardRankValue(cards[0].rank || cards[0].value);
            const r1 = cardRankValue(cards[1].rank || cards[1].value);
            if (r0 === r1) {
                const row = r0 >= 10 ? 9 : clamp(r0 - 2, 0, 9);
                const code = PAIRS_TABLE[row][col];
                if (code === 1) return "split";
                if (code === 2) return canDouble ? "double" : "hit";
            }
        }
        if (ev.soft && ev.total >= 13 && ev.total <= 20) {
            const d = SOFT_TABLE[ev.total - 13][col];
            if (d === "D") return canDouble ? "double" : "hit";
            if (d === "Ds") return canDouble ? "double" : "stand";
            if (d === "H") return "hit";
            if (d === "S") return "stand";
        }
        if (ev.total >= 17) return "stand";
        if (ev.total < 8) return "hit";
        const d = HARD_TABLE[ev.total - 8][col];
        if (d === "D") return canDouble ? "double" : "hit";
        if (d === "H") return "hit";
        return "stand";
    }

    async function syncAccount() {
        if (!getToken()) {
            showToast("Missing API token", "err");
            return false;
        }
        try {
            const { ok, json } = await gql("query{user{name balances{available{amount currency}}}}", {});
            const user = ok && json && json.data && json.data.user;
            if (!user) {
                showToast("Account sync failed", "err");
                return false;
            }
            state.stakeUser = user.name || "";
            const sel = document.getElementById("owm-currency");
            const seen = new Set(Array.from(sel ? sel.options : []).map(o => o.value));
            let bal = null;
            (user.balances || []).forEach(b => {
                const av = b && b.available;
                if (!av || !av.currency) return;
                const c = String(av.currency).toLowerCase();
                if (sel && !seen.has(c)) {
                    const opt = document.createElement("option");
                    opt.value = c;
                    opt.textContent = c.toUpperCase();
                    sel.appendChild(opt);
                    seen.add(c);
                }
                if (c === state.selectedCurrency) bal = parseFloat(av.amount) || 0;
            });
            if (bal === null && user.balances && user.balances[0] && user.balances[0].available) {
                state.selectedCurrency = String(user.balances[0].available.currency || CONFIG.defaultCurrency).toLowerCase();
                bal = parseFloat(user.balances[0].available.amount) || 0;
            }
            if (sel) sel.value = state.selectedCurrency;
            state.realBalance = bal || 0;
            updateUI();
            showToast("Synced @" + state.stakeUser, "ok");
            return true;
        } catch (_) {
            showToast("Sync error", "err");
            return false;
        }
    }

    function pushLog(rule, bet, roll, chance, pnl, tone) {
        const no = ++state.seq;
        const resTxt = (pnl >= 0 ? "+" : "-") + Math.abs(pnl).toFixed(4);
        logQueue.push({ no, rule, bet, roll, chance, resTxt, tone });
        if (!logRaf) {
            logRaf = requestAnimationFrame(() => {
                logRaf = null;
                const box = document.getElementById("owm-logs");
                if (!box || !logQueue.length) return;
                const frag = document.createDocumentFragment();
                while (logQueue.length) {
                    const item = logQueue.shift();
                    const row = document.createElement("div");
                    row.className = "m3-log-row " + item.tone;
                    row.innerHTML = `<span>${item.no}</span><span>${item.rule}</span><span>${item.bet}</span><span>${item.roll}</span><span>${item.chance}</span><span class="c-res">${item.resTxt}</span>`;
                    frag.appendChild(row);
                }
                box.prepend(frag);
                while (box.children.length > CONFIG.maxLogs) box.removeChild(box.lastChild);
            });
        }
    }

    function renderChart() {
        chartRaf = null;
        const canvas = document.getElementById("owm-chart");
        if (!canvas) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = canvas.clientWidth || 340;
        const h = canvas.clientHeight || 116;
        if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
            canvas.width = Math.floor(w * dpr);
            canvas.height = Math.floor(h * dpr);
        }
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, w, h);

        const data = state.profitHistory.length ? state.profitHistory : [0];
        const minV = Math.min(0, ...data);
        const maxV = Math.max(0, ...data);
        const span = Math.max(1e-8, maxV - minV);
        const padX = 2;
        const padY = 10;
        const toY = v => padY + ((maxV - v) / span) * Math.max(1, h - padY * 2);
        const zeroY = toY(0);

        ctx.strokeStyle = state.theme === "dark" ? "rgba(148,163,184,0.28)" : "rgba(71,85,105,0.25)";
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(padX, zeroY);
        ctx.lineTo(w - padX, zeroY);
        ctx.stroke();
        ctx.setLineDash([]);

        const last = data[data.length - 1];
        const color = last >= 0 ? "#10B981" : "#EF4444";
        const fill = last >= 0 ? "rgba(16,185,129,0.18)" : "rgba(239,68,68,0.18)";
        const pts = data.map((v, i) => [
            data.length === 1 ? padX + (w - padX * 2) : padX + (i / (data.length - 1)) * (w - padX * 2),
            toY(v)
        ]);

        ctx.beginPath();
        pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.lineTo(pts[pts.length - 1][0], zeroY);
        ctx.lineTo(pts[0][0], zeroY);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();

        ctx.beginPath();
        pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        const meta = document.getElementById("owm-chart-val");
        if (meta) {
            meta.textContent = (last >= 0 ? "+" : "-") + Math.abs(last).toFixed(4);
            meta.style.color = color;
        }
        ctx.restore();
    }

    function scheduleChart() {
        if (!chartRaf) chartRaf = requestAnimationFrame(renderChart);
    }

    function elapsedMs() {
        return state.elapsedMs + (state.isRunning && !state.isPaused && state.startTime ? Date.now() - state.startTime : 0);
    }

    function fmtTime(ms) {
        const s = Math.max(0, Math.floor(ms / 1000));
        return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map(n => String(n).padStart(2, "0")).join(":");
    }

    function updateUI() {
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        const cur = state.selectedCurrency.toUpperCase();
        const bal = activeBalance();
        const ref = state.sessionStartBalance > 0 ? state.sessionStartBalance : bal;
        const pct = ref > 0 ? (state.stats.profit / ref) * 100 : 0;
        const bps = state.stats.rolls ? (state.stats.rolls / Math.max(0.2, elapsedMs() / 1000)).toFixed(1) : "0.0";
        const phaseTag = state.phase === "BURN_DICE"
            ? `BURN ${state.cfg.burnChance.toFixed(2)}%`
            : `BJ ${state.cfg.bjStrategy.toUpperCase()} #${state.bjHandsInCycle}/${state.cfg.bjMaxHands}`;

        set("owm-status", state.isRunning ? (state.isPaused ? "PAUSED" : (Date.now() < state.rateLimitUntil ? "LIMIT" : (state.phase === "BURN_DICE" ? "BURN" : "BJ-REC"))) : "STOP");
        set("owm-user", state.stakeUser ? `@${state.stakeUser}` : "NO-USER");
        set("owm-timer", fmtTime(elapsedMs()));
        set("owm-last", `${state.lastRoll} · ${phaseTag}`);
        set("owm-bal", `${bal.toFixed(8)} ${cur}`);
        set("owm-profit", `${state.stats.profit >= 0 ? "+" : "-"}${Math.abs(state.stats.profit).toFixed(8)} ${cur} (${pct >= 0 ? "+" : "-"}${Math.abs(pct).toFixed(2)}%)`);
        set("owm-wager", `${state.stats.wagered.toFixed(8)} ${cur}`);
        set("owm-counts", `D:${state.stats.diceBurns} / BJ:${state.stats.bjHands}`);
        set("owm-speed", `${bps} b/s`);
        set("owm-acc-user", state.stakeUser ? `@${state.stakeUser}` : "Not synced");
    }

    function stopBot(reason) {
        state.elapsedMs = elapsedMs();
        state.startTime = 0;
        state.isRunning = false;
        state.isPaused = false;
        state.busy = false;
        state.bjCurrentGame = null;
        if (state.loopTimer) clearTimeout(state.loopTimer);
        state.loopTimer = null;
        if (state.timerId) clearInterval(state.timerId);
        state.timerId = null;
        document.getElementById("owm-start").disabled = false;
        document.getElementById("owm-pause").disabled = true;
        document.getElementById("owm-stop").disabled = true;
        pushLog("STOP", "-", "-", reason, 0, "info");
        updateUI();
    }

    function shouldTriggerBlackjack() {
        const ref = state.sessionStartBalance > 0 ? state.sessionStartBalance : Math.max(activeBalance(), 1e-8);
        const ddPct = (-state.stats.profit / ref) * 100;
        return state.phase === "BURN_DICE" && ddPct > state.cfg.triggerLossPct;
    }

    function nextBlackjackStake(isWin) {
        const cap = Math.max(CONFIG.minStakeFloor, Math.min(activeBalance() || state.cfg.bjMaxBet, state.cfg.bjMaxBet));
        if (state.cfg.bjStrategy === "flat" || isWin) return Math.min(cap, state.cfg.bjBaseBet);
        return Math.min(cap, Number((state.bjCurrentBet * state.cfg.bjLossMult).toFixed(8)));
    }

    function recordOutcome(kind, virtualBet, pnl, rollLabel, chanceLabel) {
        state.stats.rolls++;
        if (kind === "DICE") state.stats.diceBurns++;
        else state.stats.bjHands++;
        state.stats.wagered += virtualBet;
        state.stats.profit += pnl;
        state.lastRoll = rollLabel;

        const isWin = pnl >= 0;
        if (isWin) { state.winStreak++; state.lossStreak = 0; }
        else { state.lossStreak++; state.winStreak = 0; }

        adjustActiveBalance(pnl);
        state.profitHistory.push(Number(state.stats.profit.toFixed(8)));
        if (state.profitHistory.length > CONFIG.maxChartPoints) state.profitHistory.shift();
        scheduleChart();

        if (kind === "DICE") {
            pushLog("BURN", virtualBet.toFixed(4), rollLabel, chanceLabel, pnl, isWin ? "win" : "loss");
            if (shouldTriggerBlackjack()) {
                state.phase = "RECOVER_BJ";
                state.bjHandsInCycle = 0;
                state.bjCurrentGame = null;
                state.bjCurrentBet = Math.min(activeBalance() || state.cfg.bjMaxBet, state.cfg.bjMaxBet, state.cfg.bjBaseBet);
                pushLog("TRIG-BJ", state.bjCurrentBet.toFixed(4), "-1%", state.cfg.bjStrategy.toUpperCase(), 0, "info");
            }
        } else {
            state.bjHandsInCycle++;
            pushLog(`BJ-${state.bjHandsInCycle}`, virtualBet.toFixed(4), rollLabel, "BJ", pnl, isWin ? "win" : "loss");
            if (state.stats.profit >= 0) {
                state.phase = "BURN_DICE";
                state.bjHandsInCycle = 0;
                state.bjCurrentGame = null;
                state.bjCurrentBet = state.cfg.bjBaseBet;
                pushLog("REC-OK", state.cfg.burnBaseBet.toFixed(4), "0%", "BURN", 0, "win");
            } else {
                state.bjCurrentBet = nextBlackjackStake(isWin);
            }
            if (state.bjHandsInCycle >= state.cfg.bjMaxHands) {
                stopBot("bj cap");
                return;
            }
        }
        updateUI();
    }

    async function runDiceBurnStep() {
        const chance = state.cfg.burnChance;
        const virtualBet = Math.min(activeBalance() || state.cfg.burnBaseBet, Math.max(CONFIG.minStakeFloor, state.cfg.burnBaseBet));
        if (!state.flashMode && activeBalance() <= 0) { stopBot("no bal"); return; }
        const target = Number((100 - chance).toFixed(2));
        const { ok, status, json } = await gql(DICE_ROLL_MUTATION, {
            amount: state.flashMode ? 0 : virtualBet,
            target,
            condition: "above",
            currency: state.selectedCurrency,
            identifier: randId(21)
        });
        const rollObj = ok && json && json.data && json.data.diceRoll;
        if (!rollObj) {
            pushLog("ERR", virtualBet.toFixed(4), "HTTP " + status, chance.toFixed(2) + "%", 0, "loss");
            return;
        }
        const rNum = rollObj.state && rollObj.state.result !== undefined ? Number(rollObj.state.result) : NaN;
        const rLabel = Number.isFinite(rNum) ? rNum.toFixed(2) : "-";
        const pnl = state.flashMode
            ? Number((virtualBet * ((Number.isFinite(rNum) ? rNum > target : Math.random() * 100 < chance) ? (99 / Math.max(0.01, chance)) : 0) - virtualBet).toFixed(8))
            : (num(rollObj.payout, 0) - virtualBet);
        recordOutcome("DICE", virtualBet, pnl, rLabel, chance.toFixed(2) + "%");
    }

    async function runBlackjackRecoveryStep() {
        const virtualBet = Math.min(activeBalance() || state.cfg.bjMaxBet, state.cfg.bjMaxBet, Math.max(CONFIG.minStakeFloor, state.bjCurrentBet));
        if (!state.flashMode && activeBalance() <= 0) { stopBot("no bal"); return; }
        const currency = String(state.selectedCurrency || CONFIG.defaultCurrency).toLowerCase();
        const apiAmount = state.flashMode ? 0 : Number(virtualBet.toFixed(8));

        if (!state.bjCurrentGame) {
            const activeRes = await postBlackjack(CONFIG.endpoints.active, {}, null);
            if (activeRes.ok && activeRes.game) state.bjCurrentGame = activeRes.game;
        }
        if (!state.bjCurrentGame) {
            const betRes = await postBlackjack(CONFIG.endpoints.bet, {
                identifier: randId(21),
                currency,
                amount: apiAmount
            }, "blackjackBet");
            if (!betRes.ok) {
                const errTxt = String(betRes.error || (betRes.json && (betRes.json.error || betRes.json.message)) || ("HTTP " + (betRes.status || "ERR"))).slice(0, 20);
                pushLog("BJ-ERR", virtualBet.toFixed(4), errTxt, "BJ", 0, "loss");
                return;
            }
            state.bjCurrentGame = betRes.game;
        }

        let guard = 0;
        while (state.bjCurrentGame && state.bjCurrentGame.active && num(state.bjCurrentGame.payoutMultiplier, 0) === 0 && guard < 12) {
            guard++;
            const st = state.bjCurrentGame.state || {};
            const hand = getActivePlayerHand(st);
            const dealerCards = (st.dealer && st.dealer[0] && st.dealer[0].cards) || [];
            const dealerUp = dealerCards[0] ? (dealerCards[0].rank || dealerCards[0].value) : null;
            const cards = (hand && hand.cards) || [];
            const hist = (hand && hand.actions) || [];

            let action = "stand";
            const insDecided = hist.includes("insurance") || hist.includes("noInsurance");
            if (dealerUp === "A" && cards.length === 2 && !insDecided && (st.player || []).length === 1) {
                action = "noInsurance";
            } else {
                const available = ["hit", "stand"];
                if (cards.length === 2 && (st.player || []).length <= 1) available.push("double");
                if (cards.length === 2 && (st.player || []).length < 4) available.push("split");
                action = chooseAction(hand, dealerUp, available);
            }

            let nextRes = await postBlackjack(CONFIG.endpoints.next, { action, identifier: randId(21) }, "blackjackNext");
            if (!nextRes.ok && String(nextRes.error || "").toLowerCase().includes("invalid")) {
                nextRes = await postBlackjack(CONFIG.endpoints.next, { action: "stand", identifier: randId(21) }, "blackjackNext");
            }
            if (!nextRes.ok) {
                const errTxt = String(nextRes.error || ("HTTP " + (nextRes.status || "ERR"))).slice(0, 20);
                pushLog("BJ-NXT", virtualBet.toFixed(4), errTxt, "BJ", 0, "loss");
                return;
            }
            state.bjCurrentGame = nextRes.game;
        }

        const game = state.bjCurrentGame || {};
        const pm = num(game.payoutMultiplier, 0);
        const payout = num(game.payout, 0);
        let pnl, label;
        if (state.flashMode) {
            if (pm > 1) { pnl = Number((virtualBet * (pm - 1)).toFixed(8)); label = "WIN"; }
            else if (pm === 1) { pnl = 0; label = "PUSH"; }
            else {
                const r = Math.random();
                if (r < 0.48) { pnl = virtualBet; label = "WIN"; }
                else if (r < 0.56) { pnl = 0; label = "PUSH"; }
                else { pnl = -virtualBet; label = "LOSE"; }
            }
        } else {
            pnl = payout > 0 ? (payout - virtualBet) : -virtualBet;
            label = pm >= 2 || pnl > 0 ? "WIN" : (pm === 1 || payout === virtualBet ? "PUSH" : "LOSE");
            const walletBal = game.user && game.user.wallets && game.user.wallets[0] && game.user.wallets[0].balance;
            if (walletBal !== undefined) state.realBalance = Math.max(0, num(walletBal, state.realBalance));
        }
        state.bjCurrentGame = null;
        recordOutcome("BJ", virtualBet, pnl, label, "BJ");
    }

    async function tick() {
        if (!state.isRunning || state.isPaused || state.busy) return;
        if (Date.now() < state.rateLimitUntil) {
            state.loopTimer = setTimeout(tick, CONFIG.rateLimitPollMs);
            return;
        }
        state.busy = true;
        try {
            if (state.phase === "RECOVER_BJ") await runBlackjackRecoveryStep();
            else await runDiceBurnStep();
        } catch (err) {
            pushLog("NET", "-", (err && err.message) || "err", "-", 0, "loss");
        } finally {
            state.busy = false;
        }
        if (state.isRunning && !state.isPaused) {
            state.loopTimer = setTimeout(tick, Math.max(CONFIG.minStepDelayMs, state.cfg.stepDelayMs));
        }
    }

    function applyPanelLayout(panel) {
        if (!panel) return;
        if (state.fullScreenMode || window.innerWidth <= 640) {
            panel.classList.add("is-full");
            panel.style.left = "0"; panel.style.top = "0"; panel.style.right = "0"; panel.style.bottom = "0";
            panel.style.width = "100vw"; panel.style.height = "100dvh";
        } else {
            panel.classList.remove("is-full");
            panel.style.left = "auto"; panel.style.top = "16px"; panel.style.right = "16px"; panel.style.bottom = "auto";
            panel.style.width = "480px"; panel.style.height = "min(760px, calc(100vh - 32px))";
        }
        scheduleChart();
    }

    function applyTheme(panel) {
        if (!panel) return;
        panel.setAttribute("data-theme", state.theme);
        const sel = document.getElementById("owm-theme");
        if (sel && sel.value !== state.theme) sel.value = state.theme;
        scheduleChart();
    }

    function createUI() {
        const old = document.getElementById("BotConsole");
        if (old) old.remove();

        if (!document.getElementById("m3-owm-style")) {
            const st = document.createElement("style");
            st.id = "m3-owm-style";
            st.textContent = `
                #BotConsole.m3-panel { --bg:#F4F6FA; --surface:#FFFFFF; --surface-2:#EEF2FF; --border:#DCE2EC; --text:#0F172A; --muted:#475569; --hdr:#1E293B; --hdr-text:#F8FAFC; --accent:#4F46E5; --accent-soft:#EEF2FF; --live-bg:linear-gradient(135deg,#FFFFFF 0%,#EEF2FF 100%); --live-border:#C7D2FE; --input-bg:#FFFFFF; position:fixed; inset:0; width:100vw; height:100dvh; display:flex; flex-direction:column; background:var(--bg); color:var(--text); border:none; border-radius:0; font-family:Roboto,"Google Sans",Inter,system-ui,sans-serif; font-size:13px; z-index:999999; box-shadow:0 12px 36px rgba(15,23,42,.22); overflow:hidden; touch-action:manipulation; }
                #BotConsole.m3-panel[data-theme="dark"] { --bg:#111318; --surface:#1A1D24; --surface-2:#232832; --border:#2E3440; --text:#E6EAF2; --muted:#9AA4B8; --hdr:#161920; --hdr-text:#F1F5F9; --accent:#60A5FA; --accent-soft:#1E293B; --live-bg:linear-gradient(135deg,#1A1D24 0%,#1E2634 100%); --live-border:#2E3B52; --input-bg:#111318; }
                #BotConsole.m3-panel[data-theme="blue"] { --bg:#EBF2FA; --surface:#FFFFFF; --surface-2:#DCE8F7; --border:#B8CCE4; --text:#0B1F3A; --muted:#35527A; --hdr:#0F3D75; --hdr-text:#F8FAFC; --accent:#005FB8; --accent-soft:#DCE8F7; --live-bg:linear-gradient(135deg,#FFFFFF 0%,#DCE8F7 100%); --live-border:#9EC0E6; --input-bg:#FFFFFF; }
                #BotConsole.m3-panel:not(.is-full) { border:1px solid var(--border); border-radius:10px; }
                .m3-topappbar { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:10px 14px; background:var(--hdr); color:var(--hdr-text); border-bottom:1px solid rgba(255,255,255,.1); user-select:none; flex-shrink:0; }
                .m3-app-left { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; }
                .m3-title { font-weight:700; font-size:13.5px; letter-spacing:.2px; }
                .m3-status { font-size:11.5px; font-weight:700; color:#FCA5A5; }
                .m3-meta-tag { color:rgba(248,250,252,.78); font-size:11.5px; }
                .m3-timer { color:#93C5FD; font-size:11.5px; font-weight:700; font-variant-numeric:tabular-nums; padding:2px 6px; border-radius:5px; background:rgba(255,255,255,.1); }
                .m3-icon-btn { min-width:36px; height:32px; padding:0 10px; background:rgba(255,255,255,.14); color:var(--hdr-text); border:1px solid rgba(255,255,255,.22); border-radius:7px; font-size:11.5px; font-weight:600; cursor:pointer; }
                .m3-snackbar { position:fixed; left:50%; bottom:20px; transform:translate(-50%,16px); opacity:0; pointer-events:none; padding:10px 18px; border-radius:8px; font-size:12.5px; font-weight:600; z-index:1000000; transition:opacity .18s ease, transform .18s ease; white-space:nowrap; }
                .m3-snackbar.show { opacity:1; transform:translate(-50%,0); }
                .m3-snackbar.ok { background:#065F46; color:#ECFDF5; border:1px solid #10B981; }
                .m3-snackbar.err { background:#991B1B; color:#FEF2F2; border:1px solid #EF4444; }
                .m3-snackbar.info { background:#1E293B; color:#F8FAFC; border:1px solid #60A5FA; }
                .m3-tabs { display:flex; background:var(--surface); border-bottom:1px solid var(--border); flex-shrink:0; }
                .m3-tabs button { flex:1; height:44px; background:none; border:none; color:var(--muted); font-weight:600; font-size:12.5px; cursor:pointer; position:relative; }
                .m3-tabs button.active { color:var(--accent); background:var(--accent-soft); }
                .m3-tabs button.active::after { content:""; position:absolute; left:0; right:0; bottom:0; height:3px; background:var(--accent); }
                #bot-body { flex:1; min-height:0; display:flex; flex-direction:column; overflow:hidden; }
                .m3-page { flex:1; min-height:0; display:flex; flex-direction:column; gap:10px; overflow-y:auto; padding:12px; }
                .m3-card { background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:11px 13px; flex-shrink:0; }
                .m3-toggle-row { display:flex; justify-content:space-between; align-items:center; gap:12px; padding:10px 13px; }
                .m3-switch { position:relative; width:46px; height:24px; flex-shrink:0; }
                .m3-switch input { opacity:0; width:0; height:0; }
                .m3-slider { position:absolute; inset:0; background:var(--border); border-radius:24px; cursor:pointer; transition:.2s; }
                .m3-slider:before { content:""; position:absolute; width:18px; height:18px; left:3px; top:3px; background:#FFFFFF; border-radius:50%; transition:.2s; }
                .m3-switch input:checked + .m3-slider { background:#0D9488; }
                .m3-switch input:checked + .m3-slider:before { transform:translateX(22px); }
                .m3-live-card { padding:12px 14px; background:var(--live-bg); border-color:var(--live-border); display:flex; justify-content:space-between; align-items:center; gap:12px; }
                .m3-live-card b { font-size:15.5px; color:var(--accent); font-variant-numeric:tabular-nums; }
                .m3-kpi { display:flex; flex-direction:column; gap:8px; font-size:14.5px; line-height:1.4; font-weight:700; }
                .m3-kpi > div { display:flex; justify-content:space-between; gap:12px; }
                .m3-kpi span { color:var(--muted); font-weight:700; }
                .m3-kpi b { color:var(--text); font-weight:700; font-variant-numeric:tabular-nums; text-align:right; }
                .m3-chart-card { padding:6px 6px 8px; display:flex; flex-direction:column; gap:5px; flex-shrink:0; }
                .m3-chart-hdr { display:flex; justify-content:space-between; align-items:center; padding:0 4px; font-size:12px; font-weight:700; color:var(--muted); }
                #owm-chart { width:100%; height:116px; display:block; border-radius:8px; background:var(--surface-2); }
                .m3-btn-row { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:8px; flex-shrink:0; }
                .m3-btn { height:42px; border:none; border-radius:8px; font-weight:700; font-size:13.5px; cursor:pointer; }
                .m3-btn:disabled { opacity:.42; cursor:not-allowed; }
                .m3-filled-ok { background:#0D9488; color:#FFFFFF; }
                .m3-tonal-warn { background:#FEF3C7; color:#92400E; border:1px solid #FCD34D; }
                .m3-filled-err { background:#DC2626; color:#FFFFFF; }
                .m3-filled-pri { background:var(--accent); color:#FFFFFF; }
                .m3-tonal-sec { background:var(--hdr); color:var(--hdr-text); }
                .m3-log-card { flex:1; min-height:180px; display:flex; flex-direction:column; background:var(--surface); border:1px solid var(--border); border-radius:10px; overflow:hidden; }
                .m3-log-hdr, .m3-log-row { display:grid; grid-template-columns:38px 76px 86px 56px 66px minmax(0,1fr); gap:6px; padding:8px 9px; font-size:14px; line-height:1.4; font-variant-numeric:tabular-nums; align-items:center; }
                .m3-log-hdr { background:var(--surface-2); color:var(--muted); font-weight:700; border-bottom:1px solid var(--border); flex-shrink:0; }
                .m3-log { flex:1; min-height:0; overflow-y:auto; }
                .m3-log-row { border-bottom:1px solid var(--border); }
                .m3-log-row span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
                .m3-log-row .c-res, .m3-log-hdr span:last-child { text-align:right; }
                .m3-log-row.win { color:#15803D; background:rgba(21,128,61,.08); font-weight:600; }
                .m3-log-row.loss { color:#DC2626; background:rgba(220,38,38,.08); font-weight:600; }
                .m3-log-row.info { color:var(--muted); }
                @media (max-width:420px) {
                    .m3-log-hdr, .m3-log-row { grid-template-columns:34px 72px 80px 52px 62px minmax(0,1fr); gap:4px; padding:7px 7px; font-size:13.5px; }
                }
                .m3-section { color:var(--muted); font-size:11.5px; font-weight:700; text-transform:uppercase; letter-spacing:.5px; margin:2px 0; }
                .m3-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
                .m3-field { display:flex; flex-direction:column; gap:4px; color:var(--muted); font-size:13px; font-weight:600; }
                .m3-field input, .m3-field select { width:100%; box-sizing:border-box; height:44px; padding:0 11px; background:var(--input-bg); color:var(--text); border:1px solid var(--border); border-radius:8px; font-size:15px; }
            `;
            (document.head || document.body).appendChild(st);
        }

        loadCfg();
        const panel = document.createElement("div");
        panel.id = "BotConsole";
        panel.className = "m3-panel";
        panel.innerHTML = `
            <div class="m3-topappbar">
                <div class="m3-app-left">
                    <span class="m3-title">ORION X WAGER MACHINE</span>
                    <span id="owm-status" class="m3-status">STOP</span>
                    <span id="owm-user" class="m3-meta-tag">NO-USER</span>
                    <span id="owm-timer" class="m3-timer">00:00:00</span>
                </div>
                <div style="display:flex;gap:6px;">
                    <button id="owm-layout" class="m3-icon-btn" type="button">WIN</button>
                    <button id="owm-min" class="m3-icon-btn" type="button">_</button>
                </div>
            </div>
            <div id="owm-toast" class="m3-snackbar"></div>
            <div id="bot-body">
                <div class="m3-tabs">
                    <button id="owm-tab-main" class="active" type="button">Main</button>
                    <button id="owm-tab-cfg" type="button">Config</button>
                    <button id="owm-tab-acc" type="button">Account</button>
                </div>
                <div class="m3-page" id="owm-page-main">
                    <div class="m3-card m3-live-card">
                        <span style="color:var(--muted);font-weight:700;">State</span>
                        <b id="owm-last">- · BURN 99.98%</b>
                    </div>
                    <div class="m3-card m3-kpi">
                        <div><span>Balance</span><b id="owm-bal">0.00000000 USDT</b></div>
                        <div><span>Profit</span><b id="owm-profit">+0.00000000 USDT (0.00%)</b></div>
                        <div><span>Wager</span><b id="owm-wager">0.00000000 USDT</b></div>
                        <div><span>Counts</span><b id="owm-counts">D:0 / BJ:0</b></div>
                        <div><span>Speed</span><b id="owm-speed">0.0 b/s</b></div>
                    </div>
                    <div class="m3-card m3-chart-card">
                        <div class="m3-chart-hdr"><span>Profit Curve</span><b id="owm-chart-val">+0.0000</b></div>
                        <canvas id="owm-chart"></canvas>
                    </div>
                    <div class="m3-btn-row">
                        <button id="owm-start" class="m3-btn m3-filled-ok" type="button">START</button>
                        <button id="owm-pause" class="m3-btn m3-tonal-warn" type="button" disabled>PAUSE</button>
                        <button id="owm-stop" class="m3-btn m3-filled-err" type="button" disabled>STOP</button>
                        <button id="owm-sync" class="m3-btn m3-filled-pri" type="button">SYNC</button>
                    </div>
                    <div class="m3-log-card">
                        <div class="m3-log-hdr"><span>No</span><span>Rule</span><span>Bet</span><span>Roll</span><span>Chance</span><span>Result</span></div>
                        <div id="owm-logs" class="m3-log"></div>
                    </div>
                </div>
                <div class="m3-page" id="owm-page-cfg" style="display:none;">
                    <div class="m3-card m3-toggle-row">
                        <span style="font-weight:700;">FLASH MODE</span>
                        <label class="m3-switch">
                            <input id="owm-flash" type="checkbox" ${state.flashMode ? "checked" : ""}>
                            <span class="m3-slider"></span>
                        </label>
                    </div>
                    <div class="m3-section">Flash Balance &amp; Dice Burn</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">Flash Mode Balance <input id="cfg-flash-bal" type="number" step="1" min="0" value="${state.cfg.flashBalance}"></label>
                            <label class="m3-field">Burn Basebet <input id="cfg-burn-bet" type="number" step="0.0001" min="0.00000001" value="${state.cfg.burnBaseBet}"></label>
                            <label class="m3-field">Burn Chance % <input id="cfg-burn-ch" type="number" step="0.01" min="0.01" max="99.98" value="${state.cfg.burnChance}"></label>
                            <label class="m3-field">Trigger Loss % <input id="cfg-trig-pct" type="number" step="0.1" min="0.05" value="${state.cfg.triggerLossPct}"></label>
                            <label class="m3-field" style="grid-column:1 / -1;">Step Delay (ms) <input id="cfg-step-delay" type="number" step="5" min="10" value="${state.cfg.stepDelayMs}"></label>
                        </div>
                    </div>
                    <div class="m3-section">Blackjack Recovery</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">BJ Strategy
                                <select id="cfg-bj-strat">
                                    <option value="martingale">Martingale</option>
                                    <option value="flat">Flat</option>
                                </select>
                            </label>
                            <label class="m3-field">BJ Hand Policy
                                <select id="cfg-bj-policy">
                                    <option value="basic">Perfect Strategy</option>
                                    <option value="stand17">Stand on 17</option>
                                </select>
                            </label>
                            <label class="m3-field">BJ Basebet <input id="cfg-bj-bet" type="number" step="0.0001" min="0.00000001" value="${state.cfg.bjBaseBet}"></label>
                            <label class="m3-field">BJ Loss Mult <input id="cfg-bj-mult" type="number" step="0.1" min="1" value="${state.cfg.bjLossMult}"></label>
                            <label class="m3-field">BJ Max Bet <input id="cfg-bj-max" type="number" step="0.0001" min="0.00000001" value="${state.cfg.bjMaxBet}"></label>
                            <label class="m3-field">BJ Max Hands / Cycle <input id="cfg-bj-hands" type="number" step="1" min="1" value="${state.cfg.bjMaxHands}"></label>
                        </div>
                    </div>
                    <button id="cfg-save" class="m3-btn m3-tonal-sec" type="button">SAVE SETTINGS</button>
                </div>
                <div class="m3-page" id="owm-page-acc" style="display:none;">
                    <div class="m3-section">Appearance</div>
                    <div class="m3-card">
                        <label class="m3-field">Theme
                            <select id="owm-theme">
                                <option value="dark">Dark</option>
                                <option value="light">Light</option>
                                <option value="blue">Blue</option>
                            </select>
                        </label>
                    </div>
                    <div class="m3-section">API &amp; Currency</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">Token <input id="owm-token" type="password" placeholder="x-access-token"></label>
                            <label class="m3-field">Currency <select id="owm-currency"><option value="usdt">USDT</option></select></label>
                        </div>
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;">
                            <span>User: <b id="owm-acc-user">Not synced</b></span>
                            <button id="owm-acc-sync" class="m3-btn m3-filled-pri" type="button" style="height:36px;padding:0 14px;">SYNC</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(panel);
        applyTheme(panel);
        applyPanelLayout(panel);

        const stratSel = document.getElementById("cfg-bj-strat");
        if (stratSel) stratSel.value = state.cfg.bjStrategy;
        const polSel = document.getElementById("cfg-bj-policy");
        if (polSel) polSel.value = state.cfg.bjPolicy;

        const tokEl = document.getElementById("owm-token");
        const savedTok = getToken();
        if (tokEl && savedTok) tokEl.value = savedTok;

        const tabs = [
            { b: document.getElementById("owm-tab-main"), p: document.getElementById("owm-page-main") },
            { b: document.getElementById("owm-tab-cfg"), p: document.getElementById("owm-page-cfg") },
            { b: document.getElementById("owm-tab-acc"), p: document.getElementById("owm-page-acc") }
        ];
        tabs.forEach(t => {
            t.b.onclick = () => {
                tabs.forEach(x => {
                    x.b.classList.toggle("active", x === t);
                    x.p.style.display = x === t ? "flex" : "none";
                });
                if (t.p.id === "owm-page-main") scheduleChart();
            };
        });

        const layoutBtn = document.getElementById("owm-layout");
        layoutBtn.textContent = state.fullScreenMode ? "WIN" : "FULL";
        layoutBtn.onclick = () => {
            state.fullScreenMode = !state.fullScreenMode;
            layoutBtn.textContent = state.fullScreenMode ? "WIN" : "FULL";
            applyPanelLayout(panel);
            saveCfg(false);
        };
        window.addEventListener("resize", () => applyPanelLayout(panel));

        document.getElementById("owm-min").onclick = () => {
            const body = document.getElementById("bot-body");
            const hidden = body.style.display === "none";
            body.style.display = hidden ? "flex" : "none";
            panel.style.height = hidden ? "100dvh" : "auto";
            panel.style.bottom = hidden ? "0" : "auto";
        };

        document.getElementById("owm-theme").onchange = e => {
            state.theme = e.target.value;
            applyTheme(panel);
            saveCfg(false);
        };

        document.getElementById("owm-flash").onchange = e => {
            state.flashMode = Boolean(e.target.checked);
            if (state.flashMode) state.flashBalance = state.cfg.flashBalance;
            saveCfg(false);
            updateUI();
            showToast("Flash Mode: " + (state.flashMode ? "ON (bet 0)" : "OFF"), "info");
        };

        const pullCfg = () => {
            state.cfg.flashBalance = Math.max(0, num(document.getElementById("cfg-flash-bal").value, 1000));
            state.cfg.burnChance = Math.min(99.98, Math.max(0.01, num(document.getElementById("cfg-burn-ch").value, 99.98)));
            state.cfg.burnBaseBet = Math.max(CONFIG.minStakeFloor, num(document.getElementById("cfg-burn-bet").value, 0.001));
            state.cfg.triggerLossPct = Math.max(0.05, num(document.getElementById("cfg-trig-pct").value, 1.0));
            state.cfg.stepDelayMs = Math.max(CONFIG.minStepDelayMs, Math.floor(num(document.getElementById("cfg-step-delay").value, CONFIG.stepDelayMs)));
            state.cfg.bjStrategy = document.getElementById("cfg-bj-strat").value === "flat" ? "flat" : "martingale";
            state.cfg.bjPolicy = document.getElementById("cfg-bj-policy").value === "stand17" ? "stand17" : "basic";
            state.cfg.bjBaseBet = Math.max(CONFIG.minStakeFloor, num(document.getElementById("cfg-bj-bet").value, 0.005));
            state.cfg.bjLossMult = Math.max(1.0, num(document.getElementById("cfg-bj-mult").value, 2.0));
            state.cfg.bjMaxBet = Math.max(state.cfg.bjBaseBet, num(document.getElementById("cfg-bj-max").value, 0.05));
            state.cfg.bjMaxHands = Math.max(1, Math.floor(num(document.getElementById("cfg-bj-hands").value, 20)));
            state.selectedCurrency = String(document.getElementById("owm-currency").value || CONFIG.defaultCurrency).toLowerCase();
            if (tokEl && tokEl.value.trim().length >= 10) saveToken(tokEl.value.trim());
        };

        document.getElementById("cfg-save").onclick = () => {
            pullCfg();
            if (state.flashMode) state.flashBalance = state.cfg.flashBalance;
            state.bjCurrentBet = state.cfg.bjBaseBet;
            saveCfg(true);
            updateUI();
        };

        document.getElementById("owm-sync").onclick = () => { pullCfg(); return syncAccount(); };
        document.getElementById("owm-acc-sync").onclick = () => { pullCfg(); return syncAccount(); };

        document.getElementById("owm-start").onclick = async () => {
            pullCfg();
            if (state.isRunning && state.isPaused) {
                state.isPaused = false;
                state.startTime = Date.now();
                document.getElementById("owm-start").disabled = true;
                document.getElementById("owm-pause").disabled = false;
                tick();
                return;
            }
            if (!state.flashMode) {
                const ok = await syncAccount();
                if (!ok) return;
            } else {
                state.flashBalance = state.cfg.flashBalance;
            }

            document.getElementById("owm-logs").innerHTML = "";
            state.phase = "BURN_DICE";
            state.bjHandsInCycle = 0;
            state.bjCurrentGame = null;
            state.bjCurrentBet = state.cfg.bjBaseBet;
            state.rateLimitUntil = 0;
            state.lossStreak = 0;
            state.winStreak = 0;
            state.seq = 0;
            state.stats = { rolls: 0, diceBurns: 0, bjHands: 0, wagered: 0, profit: 0 };
            state.sessionStartBalance = activeBalance();
            state.profitHistory = [0];
            state.elapsedMs = 0;
            state.startTime = Date.now();
            state.isRunning = true;
            state.isPaused = false;

            document.getElementById("owm-start").disabled = true;
            document.getElementById("owm-pause").disabled = false;
            document.getElementById("owm-stop").disabled = false;
            if (state.timerId) clearInterval(state.timerId);
            state.timerId = setInterval(updateUI, CONFIG.uiTimerMs);
            updateUI();
            scheduleChart();
            tick();
        };

        document.getElementById("owm-pause").onclick = () => {
            if (!state.isRunning) return;
            state.isPaused = !state.isPaused;
            if (state.isPaused) {
                state.elapsedMs = elapsedMs();
                state.startTime = 0;
                if (state.loopTimer) clearTimeout(state.loopTimer);
            } else {
                state.startTime = Date.now();
                tick();
            }
            document.getElementById("owm-start").disabled = !state.isPaused;
            updateUI();
        };

        document.getElementById("owm-stop").onclick = () => stopBot("manual");

        updateUI();
        scheduleChart();
    }

    createUI();
})();
