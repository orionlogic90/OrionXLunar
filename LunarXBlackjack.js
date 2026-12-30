(function () {
    const CONFIG = {
        apiUrl: window.location.origin + "/_api",
        lockdownToken: "s5MNWtjTM5TvCMkAzxov",
        defaultCurrency: "usdt",
        storageKey: "orion_x_blackjack_v3",
        licenseUrl: "https://raw.githubusercontent.com/orionlogic90/OrionXLunar/refs/heads/main/licenses.json",
        licenseGraceMs: 24 * 60 * 60 * 1000,
        rateLimitCooldownMs: 2500,
        maxLogs: 120,
        minStakeFloor: 1e-8,
        stepDelayMs: 120,
        endpoints: {
            active: "/casino/active-bet/blackjack",
            bet: "/casino/blackjack/bet",
            next: "/casino/blackjack/next"
        }
    };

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

    const bot = {
        isRunning: false,
        isPaused: false,
        isRateLimited: false,
        rateLimitUntil: 0,
        fullScreenMode: true,
        theme: "light",
        selectedCurrency: CONFIG.defaultCurrency,
        stakeUser: "",
        licenseKey: "",
        licenseStatus: "UNVERIFIED",
        licenseExp: "",
        licenseVerifiedAt: 0,
        realBalance: 0,
        startTime: 0,
        loopTimer: null,
        toastTimer: null,
        seq: 0,
        busy: false,
        currentGame: null,
        currentBetAmt: 0,
        mgStake: 0,
        mgStep: 0,
        lastRateLogAt: 0,
        stats: {
            hands: 0,
            wins: 0,
            losses: 0,
            pushes: 0,
            wagered: 0,
            profit: 0,
            rateHits: 0
        },
        cfg: {
            baseStakePct: 0.1,
            betMode: "flat",
            mgLossPct: 100,
            mgMaxSteps: 8,
            strategy: "basic",
            maxHands: 0,
            stopLossPct: 0,
            takeProfitPct: 0
        }
    };

    function toNum(v, fallback) {
        const n = Number(v);
        return Number.isFinite(n) ? n : fallback;
    }

    function clamp(x, lo, hi) {
        return Math.max(lo, Math.min(hi, x));
    }

    function randomIdentifier(len = 21) {
        const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
        let out = "";
        for (let i = 0; i < len; i++) {
            out += chars[Math.floor(Math.random() * chars.length)];
        }
        return out;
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

    function getBaseStake() {
        const pct = clamp(toNum(bot.cfg.baseStakePct, 0.1), 0.0001, 50);
        if (bot.realBalance > 0) {
            return Number(Math.max(CONFIG.minStakeFloor, bot.realBalance * (pct / 100.0)).toFixed(8));
        }
        return CONFIG.minStakeFloor;
    }

    function getNextStake() {
        const base = getBaseStake();
        if (bot.cfg.betMode !== "martingale") return base;
        if (bot.mgStake <= 0) bot.mgStake = base;
        return Number(Math.min(Math.max(CONFIG.minStakeFloor, bot.mgStake), Math.max(CONFIG.minStakeFloor, bot.realBalance || base)).toFixed(8));
    }

    function showToast(msg, tone) {
        const el = document.getElementById("oxb-toast");
        if (!el) return;
        el.textContent = msg;
        el.className = "m3-snackbar show " + (tone || "info");
        if (bot.toastTimer) clearTimeout(bot.toastTimer);
        bot.toastTimer = setTimeout(() => {
            el.className = "m3-snackbar";
        }, 2000);
    }

    function setHeaderNote(text, tone) {
        const el = document.getElementById("oxb-hdr-note");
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

    function loadConfig() {
        try {
            const raw = localStorage.getItem(CONFIG.storageKey);
            if (!raw) return;
            const p = JSON.parse(raw);
            if (typeof p.fullScreenMode === "boolean") bot.fullScreenMode = p.fullScreenMode;
            if (typeof p.theme === "string" && ["light", "dark", "blue"].includes(p.theme)) bot.theme = p.theme;
            if (typeof p.currency === "string") bot.selectedCurrency = p.currency.toLowerCase();
            if (typeof p.licenseKey === "string") bot.licenseKey = p.licenseKey;
            if (typeof p.licenseStatus === "string") bot.licenseStatus = p.licenseStatus;
            if (typeof p.licenseExp === "string") bot.licenseExp = p.licenseExp;
            if (typeof p.licenseVerifiedAt === "number") bot.licenseVerifiedAt = p.licenseVerifiedAt;
            if (p.cfg) {
                bot.cfg.baseStakePct = clamp(toNum(p.cfg.baseStakePct, 0.1), 0.0001, 50);
                bot.cfg.betMode = ["flat", "martingale"].includes(p.cfg.betMode) ? p.cfg.betMode : "flat";
                bot.cfg.mgLossPct = clamp(toNum(p.cfg.mgLossPct, 100), 0, 1000);
                bot.cfg.mgMaxSteps = Math.max(0, Math.floor(toNum(p.cfg.mgMaxSteps, 8)));
                bot.cfg.strategy = ["basic", "stand17"].includes(p.cfg.strategy) ? p.cfg.strategy : "basic";
                bot.cfg.maxHands = Math.max(0, Math.floor(toNum(p.cfg.maxHands, 0)));
                bot.cfg.stopLossPct = Math.max(0, toNum(p.cfg.stopLossPct, 0));
                bot.cfg.takeProfitPct = Math.max(0, toNum(p.cfg.takeProfitPct, 0));
            }
        } catch (_) {}
    }

    function saveConfig(notifyPopup) {
        try {
            localStorage.setItem(CONFIG.storageKey, JSON.stringify({
                currency: bot.selectedCurrency,
                fullScreenMode: bot.fullScreenMode,
                theme: bot.theme,
                licenseKey: bot.licenseKey,
                licenseStatus: bot.licenseStatus,
                licenseExp: bot.licenseExp,
                licenseVerifiedAt: bot.licenseVerifiedAt,
                cfg: bot.cfg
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
                const c = String(av.currency).toLowerCase();
                if (sel && !existing.has(c)) {
                    const opt = document.createElement("option");
                    opt.value = c;
                    opt.textContent = c.toUpperCase();
                    sel.appendChild(opt);
                    existing.add(c);
                }
                if (c === bot.selectedCurrency.toLowerCase()) {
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
            return user;
        } catch (_) {
            return null;
        }
    }

    function cardRankValue(rank) {
        if (rank === "A") return 11;
        if (["K", "Q", "J", "10", "T"].includes(String(rank).toUpperCase())) return 10;
        return toNum(rank, 0);
    }

    function evaluateHand(cards) {
        const list = Array.isArray(cards) ? cards : [];
        let total = 0;
        let aces = 0;
        for (const c of list) {
            const raw = typeof c === "object" && c !== null ? (c.rank || c.value || c.card || "") : c;
            const s = String(raw).replace(/[^AKQJT0-9]/gi, "").toUpperCase();
            const r = s.startsWith("10") ? "10" : s.slice(0, 1);
            if (r === "A") {
                aces++;
                total += 11;
            } else {
                total += cardRankValue(r);
            }
        }
        let soft = aces > 0;
        while (total > 21 && aces > 0) {
            total -= 10;
            aces--;
            soft = aces > 0;
        }
        return { total, soft };
    }

    function formatCards(cards) {
        if (!Array.isArray(cards) || cards.length === 0) return "-";
        return cards.map(c => {
            if (typeof c === "string") return c;
            const r = c.rank || c.value || "?";
            const suitMap = { spades: "♠", hearts: "♥", diamonds: "♦", clubs: "♣" };
            const s = suitMap[String(c.suit || "").toLowerCase()] || (c.suit || "");
            return `${r}${s}`;
        }).join(" ");
    }

    function getActivePlayerHand(state) {
        const hands = (state && state.player) || [];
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
        const evalHand = evaluateHand(cards);
        if (bot.cfg.strategy === "stand17") {
            return evalHand.total < 17 ? "hit" : "stand";
        }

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

        if (evalHand.soft && evalHand.total >= 13 && evalHand.total <= 20) {
            const d = SOFT_TABLE[evalHand.total - 13][col];
            if (d === "D") return canDouble ? "double" : "hit";
            if (d === "Ds") return canDouble ? "double" : "stand";
            if (d === "H") return "hit";
            if (d === "S") return "stand";
        }

        if (evalHand.total >= 17) return "stand";
        if (evalHand.total < 8) return "hit";
        const d = HARD_TABLE[evalHand.total - 8][col];
        if (d === "D") return canDouble ? "double" : "hit";
        if (d === "H") return "hit";
        return "stand";
    }

    function upsertLogRow(key, noTrade, action, betAmount, handLabel, result, tone) {
        const box = document.getElementById("p-logs");
        if (!box) return;
        const html =
            `<span class="c-no">${noTrade}</span>` +
            `<span class="c-rule">${action}</span>` +
            `<span class="c-bet">${betAmount}</span>` +
            `<span class="c-tgt">${handLabel}</span>` +
            `<span class="c-res" title="${String(result).replace(/"/g, "&quot;")}">${result}</span>`;

        let row = key ? box.querySelector(`[data-key="${CSS.escape(String(key))}"]`) : null;
        if (row) {
            row.className = "m3-log-row " + (tone || "info");
            row.innerHTML = html;
            return;
        }
        row = document.createElement("div");
        row.className = "m3-log-row " + (tone || "info");
        if (key) row.setAttribute("data-key", String(key));
        row.innerHTML = html;
        box.prepend(row);
        while (box.children.length > CONFIG.maxLogs) box.removeChild(box.lastChild);
    }

    function updateHandsDisplay(game) {
        const pCardsEl = document.getElementById("bj-player-cards");
        const dCardsEl = document.getElementById("bj-dealer-cards");
        const pTotalEl = document.getElementById("bj-player-total");
        const dTotalEl = document.getElementById("bj-dealer-total");
        if (!game) {
            if (pCardsEl) pCardsEl.textContent = "-";
            if (dCardsEl) dCardsEl.textContent = "-";
            if (pTotalEl) pTotalEl.textContent = "0";
            if (dTotalEl) dTotalEl.textContent = "0";
            return;
        }
        const st = game.state || {};
        const hand = getActivePlayerHand(st);
        const pCards = (hand && hand.cards) || [];
        const dCards = ((st.dealer && st.dealer[0] && st.dealer[0].cards) || []);
        const pEval = evaluateHand(pCards);
        const dEval = evaluateHand(dCards);
        if (pCardsEl) pCardsEl.textContent = formatCards(pCards);
        if (dCardsEl) dCardsEl.textContent = formatCards(dCards);
        if (pTotalEl) pTotalEl.textContent = `${pEval.total}${pEval.soft ? "s" : ""}`;
        if (dTotalEl) dTotalEl.textContent = `${dEval.total}${dEval.soft ? "s" : ""}`;
    }

    function updateStatsDisplay() {
        const set = (id, v) => {
            const el = document.getElementById(id);
            if (el) el.textContent = v;
        };
        const elapsed = bot.startTime ? Math.max(0.1, (Date.now() - bot.startTime) / 1000) : 0;
        const hps = elapsed ? (bot.stats.hands / elapsed).toFixed(1) : "0.0";
        const sign = bot.stats.profit >= 0 ? "+" : "-";
        const modeTag = bot.cfg.betMode === "martingale" ? `MG S${bot.mgStep}` : "FLAT";
        set("bj-mode-tag", modeTag);
        set("st-balance", bot.realBalance.toFixed(8));
        set("st-wagered", bot.stats.wagered.toFixed(8));
        set("st-profit", sign + Math.abs(bot.stats.profit).toFixed(8));
        set("st-nextbet", getNextStake().toFixed(8));
        set("st-wl", `${bot.stats.wins}/${bot.stats.losses}/${bot.stats.pushes}`);
        set("st-speed", hps + " h/s");
        set("st-limit", String(bot.stats.rateHits));
        set("rl-user-tag", bot.stakeUser ? `@${bot.stakeUser}` : "NO-USER");
        set("acc-user-val", bot.stakeUser ? `@${bot.stakeUser}` : "Not synced");
    }

    function toggleStartStop(running) {
        const st = document.getElementById("botStatus");
        const bStart = document.getElementById("p-start");
        const bPause = document.getElementById("p-pause");
        const bStop = document.getElementById("p-stop");
        if (st) {
            st.textContent = running ? (bot.isPaused ? "PAUSED" : (bot.isRateLimited ? "LIMIT" : "RUN")) : "STOP";
            st.style.color = running ? (bot.isPaused || bot.isRateLimited ? "#FBBF24" : "#34D399") : "#FCA5A5";
        }
        if (bStart) bStart.disabled = running && !bot.isPaused;
        if (bPause) bPause.disabled = !running;
        if (bStop) bStop.disabled = !running;
        updateStatsDisplay();
    }

    function stopBotNow(reason) {
        bot.isRunning = false;
        bot.isPaused = false;
        bot.isRateLimited = false;
        bot.busy = false;
        setHeaderNote("");
        if (bot.loopTimer) clearTimeout(bot.loopTimer);
        bot.loopTimer = null;
        toggleStartStop(false);
        upsertLogRow("stop", bot.stats.hands || "-", "STOP", "-", "-", reason, "info");
    }

    function isRateLimitError(status, json) {
        if (status === 429 || status === 503) return true;
        const msg = String((json && (json.error || json.message || (json.errors && json.errors[0] && json.errors[0].message))) || "").toLowerCase();
        return msg.includes("rate") || msg.includes("limit") || msg.includes("too many") || msg.includes("slow");
    }

    function triggerRateLimitResume(waitMs) {
        const delay = Math.max(1000, waitMs || CONFIG.rateLimitCooldownMs);
        const until = Date.now() + delay;
        if (until > bot.rateLimitUntil) bot.rateLimitUntil = until;
        bot.isRateLimited = true;
        bot.stats.rateHits++;
        setHeaderNote("limit -> resume", "warn");
        toggleStartStop(true);
        const now = Date.now();
        if (now - bot.lastRateLogAt > 1500) {
            bot.lastRateLogAt = now;
            upsertLogRow("rl_" + now, bot.stats.hands || "-", "LIMIT", "-", "-", "auto resume " + (delay / 1000).toFixed(1) + "s", "info");
        }
    }

    async function postBlackjack(endpointPath, bodyObj, fieldName) {
        const token = getAuthToken();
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
        if (isRateLimitError(res.status, json)) {
            triggerRateLimitResume(CONFIG.rateLimitCooldownMs);
            return { ok: false, rateLimited: true, json };
        }
        if (json && Array.isArray(json.errors) && json.errors.length > 0) {
            return { ok: false, status: res.status, error: String(json.errors[0].message || "API error"), json };
        }
        const game = fieldName ? (json && json[fieldName]) : (json && json.user && json.user.activeCasinoBet);
        return { ok: res.ok && Boolean(game), status: res.status, game, json };
    }

    function applyMartingaleProgression(win, push, baseStake) {
        if (bot.cfg.betMode !== "martingale") {
            bot.mgStake = baseStake;
            bot.mgStep = 0;
            return;
        }
        if (win) {
            bot.mgStep = 0;
            bot.mgStake = baseStake;
            return;
        }
        if (push) return;

        bot.mgStep++;
        if (bot.cfg.mgMaxSteps > 0 && bot.mgStep > bot.cfg.mgMaxSteps) {
            bot.mgStep = 0;
            bot.mgStake = baseStake;
            return;
        }
        const mult = 1 + (clamp(toNum(bot.cfg.mgLossPct, 100), 0, 1000) / 100.0);
        const prev = bot.mgStake > 0 ? bot.mgStake : baseStake;
        bot.mgStake = Number(Math.max(CONFIG.minStakeFloor, prev * mult).toFixed(8));
    }

    function finishRound(game, fallbackStake) {
        const pm = toNum(game.payoutMultiplier, 0);
        const payout = toNum(game.payout, 0);
        const amount = toNum(game.amount, fallbackStake);
        const pnl = payout > 0 ? (payout - amount) : -amount;
        const win = pm >= 2.0 || pnl > 0;
        const push = !win && ((pm === 1.0) || (payout === amount && amount > 0));

        bot.stats.hands++;
        bot.stats.profit += pnl;
        if (win) bot.stats.wins++;
        else if (push) bot.stats.pushes++;
        else bot.stats.losses++;

        applyMartingaleProgression(win, push, getBaseStake());

        const walletBal = game.user && game.user.wallets && game.user.wallets[0] && game.user.wallets[0].balance;
        bot.realBalance = walletBal !== undefined
            ? Math.max(0, toNum(walletBal, bot.realBalance + pnl))
            : Math.max(0, bot.realBalance + pnl);

        const st = game.state || {};
        const pEval = evaluateHand((getActivePlayerHand(st) || {}).cards || []);
        const dEval = evaluateHand(((st.dealer && st.dealer[0] && st.dealer[0].cards) || []));
        const tone = win ? "win" : (push ? "info" : "loss");
        const modeLabel = bot.cfg.betMode === "martingale" ? `MG${bot.mgStep}` : "FLAT";
        const label = push ? "PUSH" : ((pnl >= 0 ? "+" : "-") + Math.abs(pnl).toFixed(4));
        const seq = ++bot.seq;
        upsertLogRow("h_" + seq, seq, modeLabel, amount.toFixed(4), `${pEval.total}v${dEval.total}`, label, tone);

        bot.currentGame = null;
        bot.currentBetAmt = 0;
        updateStatsDisplay();
    }

    function checkSessionLimits() {
        if (bot.cfg.maxHands > 0 && bot.stats.hands >= bot.cfg.maxHands) {
            stopBotNow("max hands reached");
            return true;
        }
        if (bot.realBalance > 0) {
            const pct = (bot.stats.profit / bot.realBalance) * 100;
            if (bot.cfg.takeProfitPct > 0 && pct >= bot.cfg.takeProfitPct) {
                stopBotNow("take profit hit");
                return true;
            }
            if (bot.cfg.stopLossPct > 0 && pct <= -Math.abs(bot.cfg.stopLossPct)) {
                stopBotNow("stop loss hit");
                return true;
            }
        }
        return false;
    }

    function scheduleNextStep(delayMs) {
        if (bot.loopTimer) clearTimeout(bot.loopTimer);
        if (!bot.isRunning || bot.isPaused) return;
        bot.loopTimer = setTimeout(stepBlackjack, delayMs);
    }

    async function stepBlackjack() {
        if (!bot.isRunning || bot.isPaused || bot.busy || !hasActiveLicense()) return;
        const token = getAuthToken();
        if (!token) {
            stopBotNow("missing token");
            return;
        }
        if (bot.isRateLimited) {
            if (Date.now() < bot.rateLimitUntil) {
                scheduleNextStep(250);
                return;
            }
            bot.isRateLimited = false;
            setHeaderNote("");
            toggleStartStop(true);
        }

        bot.busy = true;
        try {
            const currency = String(bot.selectedCurrency || CONFIG.defaultCurrency).toLowerCase();

            if (!bot.currentGame) {
                const activeRes = await postBlackjack(CONFIG.endpoints.active, {}, null);
                if (activeRes.ok && activeRes.game) {
                    bot.currentGame = activeRes.game;
                    bot.currentBetAmt = toNum(activeRes.game.amount, getNextStake());
                }
            }

            if (!bot.currentGame) {
                const stake = getNextStake();
                const res = await postBlackjack(CONFIG.endpoints.bet, {
                    identifier: randomIdentifier(21),
                    currency,
                    amount: Number(stake.toFixed(8))
                }, "blackjackBet");

                if (!res.ok) {
                    const errTxt = String(res.error || (res.json && (res.json.error || res.json.message)) || ("HTTP " + (res.status || "ERR"))).slice(0, 32);
                    upsertLogRow("err_" + (++bot.seq), bot.seq, "BET", stake.toFixed(4), "-", errTxt, "loss");
                    scheduleNextStep(res.rateLimited ? CONFIG.rateLimitCooldownMs : 700);
                    return;
                }

                bot.currentGame = res.game;
                bot.currentBetAmt = stake;
                bot.stats.wagered += stake;
                updateHandsDisplay(bot.currentGame);

                if (!bot.currentGame.active || toNum(bot.currentGame.payoutMultiplier, 0) > 0) {
                    finishRound(bot.currentGame, stake);
                    if (checkSessionLimits()) return;
                    scheduleNextStep(CONFIG.stepDelayMs);
                    return;
                }
            }

            const st = bot.currentGame.state || {};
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

            const nextRes = await postBlackjack(CONFIG.endpoints.next, {
                action,
                identifier: randomIdentifier(21)
            }, "blackjackNext");

            if (!nextRes.ok) {
                const errLower = String(nextRes.error || "").toLowerCase();
                if (errLower.includes("invalid")) {
                    const fb = await postBlackjack(CONFIG.endpoints.next, {
                        action: "stand",
                        identifier: randomIdentifier(21)
                    }, "blackjackNext");
                    if (fb.ok) bot.currentGame = fb.game;
                } else {
                    const errTxt = String(nextRes.error || ("HTTP " + (nextRes.status || "ERR"))).slice(0, 32);
                    upsertLogRow("nxt_" + (++bot.seq), bot.seq, action.toUpperCase(), bot.currentBetAmt.toFixed(4), "-", errTxt, "loss");
                    scheduleNextStep(nextRes.rateLimited ? CONFIG.rateLimitCooldownMs : 500);
                    return;
                }
            } else {
                if (action === "double") bot.stats.wagered += bot.currentBetAmt;
                bot.currentGame = nextRes.game;
            }

            updateHandsDisplay(bot.currentGame);
            if (bot.currentGame && (!bot.currentGame.active || toNum(bot.currentGame.payoutMultiplier, 0) > 0)) {
                finishRound(bot.currentGame, bot.currentBetAmt);
                if (checkSessionLimits()) return;
            }
        } catch (err) {
            upsertLogRow("net_" + (++bot.seq), bot.seq, "NET", "-", "-", (err && err.message) || "fetch err", "loss");
            triggerRateLimitResume(CONFIG.rateLimitCooldownMs);
        } finally {
            bot.busy = false;
        }

        scheduleNextStep(CONFIG.stepDelayMs);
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
            panel.style.height = "min(760px, calc(100vh - 32px))";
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

        if (!document.getElementById("m3-bj-style")) {
            const st = document.createElement("style");
            st.id = "m3-bj-style";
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
                .m3-live-card { padding:13px 15px; background:var(--live-bg); border-color:var(--live-border); display:flex; flex-direction:column; gap:8px; }
                .m3-hand-row { display:flex; justify-content:space-between; align-items:center; gap:10px; font-size:12px; }
                .m3-hand-row b { font-size:14px; color:var(--accent); font-variant-numeric:tabular-nums; }
                .m3-kpi { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px 16px; font-size:11.5px; }
                .m3-kpi > div { display:flex; justify-content:space-between; gap:8px; }
                .m3-kpi span { color:var(--muted); }
                .m3-kpi b { color:var(--text); font-variant-numeric:tabular-nums; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
                .m3-btn-row { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:8px; flex-shrink:0; }
                .m3-btn { height:40px; border:none; border-radius:8px; font-weight:700; font-size:12px; cursor:pointer; }
                .m3-btn:disabled { opacity:.42; cursor:not-allowed; }
                .m3-filled-ok { background:#0D9488; color:#FFFFFF; }
                .m3-tonal-warn { background:#FEF3C7; color:#92400E; border:1px solid #FCD34D; }
                .m3-filled-err { background:#DC2626; color:#FFFFFF; }
                .m3-filled-pri { background:var(--accent); color:#FFFFFF; }
                .m3-tonal-sec { background:var(--hdr); color:var(--hdr-text); }
                .m3-log-card { flex:1; min-height:190px; display:flex; flex-direction:column; background:var(--surface); border:1px solid var(--border); border-radius:10px; overflow:hidden; }
                .m3-log-hdr, .m3-log-row { display:grid; grid-template-columns:minmax(36px,46px) minmax(48px,62px) minmax(60px,78px) minmax(56px,70px) minmax(0,1fr); gap:6px; padding:7px 10px; font-size:11px; font-variant-numeric:tabular-nums; align-items:center; }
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
                .m3-lic-row { display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; font-size:12px; }
                .m3-lic-badge { padding:3px 9px; border-radius:6px; font-size:10.5px; font-weight:700; }
                .m3-lic-badge.ok { background:#DCFCE7; color:#15803D; }
                .m3-lic-badge.err { background:#FEE2E2; color:#B91C1C; }
                .m3-lic-badge.idle { background:var(--surface-2); color:var(--muted); }
            `;
            (document.head || document.body).appendChild(st);
        }

        loadConfig();
        const panel = document.createElement("div");
        panel.id = "BotConsole";
        panel.className = "m3-panel";
        panel.innerHTML = `
            <div class="m3-topappbar" id="botHeader">
                <div class="m3-app-left">
                    <span class="m3-title">Orion X Blackjack</span>
                    <span id="botStatus" class="m3-status" style="color:#FCA5A5;">STOP</span>
                    <span id="bj-mode-tag" class="m3-meta-tag">FLAT</span>
                    <span id="rl-user-tag" class="m3-meta-tag">NO-USER</span>
                </div>
                <div class="m3-app-right">
                    <span id="oxb-hdr-note" class="m3-chip"></span>
                    <button id="btn-layout" class="m3-icon-btn" type="button">WIN</button>
                    <button id="btn-minimize" class="m3-icon-btn" type="button">_</button>
                </div>
            </div>
            <div id="oxb-toast" class="m3-snackbar"></div>
            <div id="bot-body">
                <div class="m3-tabs">
                    <button id="oxb-tab-main" class="active" type="button">Main</button>
                    <button id="oxb-tab-cfg" type="button">Config</button>
                    <button id="oxb-tab-acc" type="button">Account</button>
                </div>
                <div class="m3-page" id="oxb-page-main">
                    <div class="m3-card m3-live-card">
                        <div class="m3-hand-row">
                            <span>Dealer: <span id="bj-dealer-cards">-</span></span>
                            <b id="bj-dealer-total">0</b>
                        </div>
                        <div class="m3-hand-row">
                            <span>Player: <span id="bj-player-cards">-</span></span>
                            <b id="bj-player-total">0</b>
                        </div>
                    </div>
                    <div class="m3-card m3-kpi">
                        <div><span>Bal</span><b id="st-balance">0.00000000</b></div>
                        <div><span>Wager</span><b id="st-wagered">0.00000000</b></div>
                        <div><span>Profit</span><b id="st-profit">+0.00000000</b></div>
                        <div><span>Stake</span><b id="st-nextbet">0.00000000</b></div>
                        <div><span>W/L/P</span><b id="st-wl">0/0/0</b></div>
                        <div><span>Speed</span><b id="st-speed">0.0 h/s</b></div>
                        <div><span>Limit</span><b id="st-limit">0</b></div>
                    </div>
                    <div class="m3-btn-row">
                        <button id="p-start" class="m3-btn m3-filled-ok" type="button">START</button>
                        <button id="p-pause" class="m3-btn m3-tonal-warn" type="button" disabled>PAUSE</button>
                        <button id="p-stop" class="m3-btn m3-filled-err" type="button" disabled>STOP</button>
                        <button id="p-login" class="m3-btn m3-filled-pri" type="button">SYNC</button>
                    </div>
                    <div class="m3-log-card">
                        <div class="m3-log-hdr">
                            <span>No</span><span>Mode</span><span>Bet</span><span>Hands</span><span>Result</span>
                        </div>
                        <div class="m3-log" id="p-logs"></div>
                    </div>
                </div>
                <div class="m3-page" id="oxb-page-cfg" style="display:none;">
                    <div class="m3-section">Bet & Martingale</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">Bet Mode
                                <select id="bj-bet-mode">
                                    <option value="flat">Flat Bet</option>
                                    <option value="martingale">Martingale</option>
                                </select>
                            </label>
                            <label class="m3-field">Base Stake %
                                <input id="bj-stake-pct" type="number" step="0.01" value="${bot.cfg.baseStakePct}">
                            </label>
                            <label class="m3-field">Loss Increase % (100=2x)
                                <input id="bj-mg-loss-pct" type="number" step="5" min="0" max="1000" value="${bot.cfg.mgLossPct}">
                            </label>
                            <label class="m3-field">MG Max Steps (0=∞)
                                <input id="bj-mg-max-steps" type="number" min="0" value="${bot.cfg.mgMaxSteps}">
                            </label>
                        </div>
                    </div>
                    <div class="m3-section">Strategy & Limits</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">Strategy
                                <select id="bj-strategy">
                                    <option value="basic">Perfect Strategy</option>
                                    <option value="stand17">Stand on 17</option>
                                </select>
                            </label>
                            <label class="m3-field">Max Hands (0=∞)
                                <input id="bj-max-hands" type="number" min="0" value="${bot.cfg.maxHands}">
                            </label>
                            <label class="m3-field">Take Profit %
                                <input id="bj-tp-pct" type="number" step="0.5" min="0" value="${bot.cfg.takeProfitPct}">
                            </label>
                            <label class="m3-field">Stop Loss %
                                <input id="bj-sl-pct" type="number" step="0.5" min="0" value="${bot.cfg.stopLossPct}">
                            </label>
                        </div>
                    </div>
                    <button id="bj-save" class="m3-btn m3-tonal-sec" type="button">SAVE SETTINGS</button>
                </div>
                <div class="m3-page" id="oxb-page-acc" style="display:none;">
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

        const modeSel = document.getElementById("bj-bet-mode");
        if (modeSel) modeSel.value = bot.cfg.betMode;
        const stratSel = document.getElementById("bj-strategy");
        if (stratSel) stratSel.value = bot.cfg.strategy;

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
            { btn: document.getElementById("oxb-tab-main"), page: document.getElementById("oxb-page-main") },
            { btn: document.getElementById("oxb-tab-cfg"), page: document.getElementById("oxb-page-cfg") },
            { btn: document.getElementById("oxb-tab-acc"), page: document.getElementById("oxb-page-acc") }
        ];
        tabs.forEach(t => {
            t.btn.onclick = () => {
                tabs.forEach(x => {
                    x.btn.classList.toggle("active", x === t);
                    x.page.style.display = x === t ? "flex" : "none";
                });
            };
        });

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

        document.getElementById("bj-save").onclick = () => {
            bot.cfg.betMode = document.getElementById("bj-bet-mode").value;
            bot.cfg.baseStakePct = clamp(toNum(document.getElementById("bj-stake-pct").value, 0.1), 0.0001, 50);
            bot.cfg.mgLossPct = clamp(toNum(document.getElementById("bj-mg-loss-pct").value, 100), 0, 1000);
            bot.cfg.mgMaxSteps = Math.max(0, Math.floor(toNum(document.getElementById("bj-mg-max-steps").value, 8)));
            bot.cfg.strategy = document.getElementById("bj-strategy").value;
            bot.cfg.maxHands = Math.max(0, Math.floor(toNum(document.getElementById("bj-max-hands").value, 0)));
            bot.cfg.takeProfitPct = Math.max(0, toNum(document.getElementById("bj-tp-pct").value, 0));
            bot.cfg.stopLossPct = Math.max(0, toNum(document.getElementById("bj-sl-pct").value, 0));
            bot.mgStake = getBaseStake();
            bot.mgStep = 0;
            saveConfig(true);
            updateStatsDisplay();
        };

        const validateAndSync = async () => {
            const ok = await verifyLicense();
            if (!ok) {
                bot.stakeUser = "";
                bot.realBalance = 0;
                updateStatsDisplay();
                return false;
            }
            const t = tokInput ? tokInput.value.trim() : "";
            if (t.length >= 10) saveToken(t);
            await syncUserInfo();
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
            const t = tokInput ? tokInput.value.trim() : "";
            if (t.length >= 10) saveToken(t);
            await syncUserInfo();
            saveConfig(false);

            bot.stats = { hands: 0, wins: 0, losses: 0, pushes: 0, wagered: 0, profit: 0, rateHits: 0 };
            bot.seq = 0;
            bot.mgStep = 0;
            bot.mgStake = getBaseStake();
            bot.currentGame = null;
            bot.currentBetAmt = 0;
            bot.startTime = Date.now();
            bot.isRunning = true;
            bot.isPaused = false;
            bot.isRateLimited = false;
            bot.rateLimitUntil = 0;
            setHeaderNote("");
            toggleStartStop(true);
            stepBlackjack();
        };

        document.getElementById("p-pause").onclick = () => {
            if (!bot.isRunning) return;
            bot.isPaused = !bot.isPaused;
            if (bot.isPaused) setHeaderNote("paused", "warn");
            else {
                setHeaderNote("");
                scheduleNextStep(CONFIG.stepDelayMs);
            }
            toggleStartStop(true);
        };

        document.getElementById("p-stop").onclick = () => {
            stopBotNow("manual");
        };

        updateStatsDisplay();
        if (savedTok && hasActiveLicense()) {
            syncUserInfo().then(updateStatsDisplay);
        }
    }

    createUI();
})();
