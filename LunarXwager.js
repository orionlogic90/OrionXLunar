(function () {
    // Configuration for GraphQL endpoint, license verification, pacing, default wager cap, and Fengari CDN fallbacks
    const CONFIG = {
        graphqlUrl: window.location.origin + "/_api/graphql",
        defaultCurrency: "usdt",
        storageKey: "orion_x_dice_v8",
        licenseUrl: "https://raw.githubusercontent.com/orionlogic90/OrionXLunar/refs/heads/main/licenses.json",
        licenseGraceMs: 24 * 60 * 60 * 1000,
        rateLimitCooldownMs: 2500,
        stepDelayMs: 120,
        wagerChance: 99.98,
        defaultWagerCap: 5,
        maxLogs: 80,
        minStakeFloor: 1e-8,
        fengariUrls: [
            "https://cdn.jsdelivr.net/npm/fengari-web@0.1.4/dist/fengari-web.js",
            "https://unpkg.com/fengari-web@0.1.4/dist/fengari-web.js"
        ]
    };

    const DEFAULT_LUA = `basebet = 0.0001
chance = 49.5
bethigh = true
nextbet = basebet
info = "lua-marti"

function dobet()
    if partialprofit > 0 then
        resetpartialprofit()
    end
    if win then
        nextbet = basebet
    else
        nextbet = previousbet * 2
    end
    info = string.format("W:%d L:%d", wins, losses)
end`;

    const DICE_BET_MUTATION = `mutation DiceRoll($amount: Float!, $target: Float!, $condition: CasinoGameDiceConditionEnum!, $currency: CurrencyEnum!, $identifier: String) {
  diceRoll(amount: $amount, target: $target, condition: $condition, currency: $currency, identifier: $identifier) {
    id
    active
    payoutMultiplier
    amount
    payout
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

    const bot = {
        isRunning: false,
        isPaused: false,
        isRateLimited: false,
        rateLimitUntil: 0,
        wagerMode: false,
        wagerInFlight: 0,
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
        lastRateLogAt: 0,
        lastRoll: "-",
        lastChance: 49.5,
        currentBet: 0,
        previousBet: 0,
        currentProfit: 0,
        lastWin: false,
        winStreak: 0,
        lossStreak: 0,
        maxWinStreak: 0,
        maxLossStreak: 0,
        maxProfit: 0,
        maxDrop: 0,
        lastProfitResetMark: 0,
        chanceArrayIdx: 0,
        luaMode: false,
        luaEngine: null,
        luaStopIfWin: false,
        luaPartialProfit: 0,
        luaInfo: "",
        clientSeed: "orion_seed_01",
        stats: {
            rolls: 0,
            wins: 0,
            losses: 0,
            wagered: 0,
            profit: 0,
            rateHits: 0
        },
        cfg: {
            baseBet: 0.0001,
            wagerBaseBet: 0.0001,
            wagerCap: CONFIG.defaultWagerCap,
            chance: 49.5,
            randomChance: true,
            chanceMin: 35,
            chanceMax: 65,
            chanceArrayRaw: "1,2,3,4,5",
            chanceArray: [1, 2, 3, 4, 5],
            conditionMode: "random",
            minBet: 0,
            maxBet: 0,
            onLossAction: "increase",
            onLossPct: 100,
            lossStreakReq: 2,
            lossStreakType: "loss",
            onWinAction: "reset",
            onWinPct: 0,
            winStreakReq: 2,
            winStreakType: "win",
            resetBaseOnProfit: 0,
            targetProfit: 0,
            stopLoss: 0,
            luaScript: DEFAULT_LUA
        }
    };

    let logQueue = [];
    let logRafId = null;
    let fengariPromise = null;

    function toNum(v, fallback) {
        const n = Number(v);
        return Number.isFinite(n) ? n : fallback;
    }

    function clamp(x, lo, hi) {
        return Math.max(lo, Math.min(hi, x));
    }

    function getWagerCap() {
        return Math.max(1, Math.min(20, Math.floor(toNum(bot.cfg.wagerCap, CONFIG.defaultWagerCap))));
    }

    function parseChanceArray(raw) {
        const cleaned = String(raw ?? "").trim();
        if (!cleaned || cleaned === "0") return [];
        const parts = cleaned
            .split(/[\s,;|]+/)
            .map(s => Number(s.trim()))
            .filter(n => Number.isFinite(n) && n > 0 && n <= 98);
        return parts.map(n => Number(n.toFixed(2)));
    }

    function isChanceArrayActive() {
        return Array.isArray(bot.cfg.chanceArray) && bot.cfg.chanceArray.length > 0;
    }

    function randomIdentifier(len = 21) {
        const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
        let out = "";
        for (let i = 0; i < len; i++) {
            out += chars[Math.floor(Math.random() * chars.length)];
        }
        return out;
    }

    function resolveChance() {
        if (isChanceArrayActive()) {
            const idx = bot.chanceArrayIdx % bot.cfg.chanceArray.length;
            return Number(clamp(bot.cfg.chanceArray[idx], 0.01, 98).toFixed(2));
        }
        if (!bot.cfg.randomChance) {
            return Number(clamp(toNum(bot.cfg.chance, 49.5), 0.01, 98).toFixed(2));
        }
        let lo = clamp(toNum(bot.cfg.chanceMin, 35), 0.01, 98);
        let hi = clamp(toNum(bot.cfg.chanceMax, 65), 0.01, 98);
        if (lo > hi) {
            const tmp = lo;
            lo = hi;
            hi = tmp;
        }
        return Number((lo + Math.random() * (hi - lo)).toFixed(2));
    }

    function resolveCondition() {
        if (bot.cfg.conditionMode === "above") return "above";
        if (bot.cfg.conditionMode === "below") return "below";
        return Math.random() < 0.5 ? "above" : "below";
    }

    function chanceToTarget(chance, condition) {
        const c = clamp(toNum(chance, 49.5), 0.01, 99.98);
        return condition === "below"
            ? Number(c.toFixed(2))
            : Number((100 - c).toFixed(2));
    }

    function applyMinMaxBet(amount) {
        let amt = Math.max(CONFIG.minStakeFloor, toNum(amount, bot.cfg.baseBet));
        const minB = Math.max(0, toNum(bot.cfg.minBet, 0));
        const maxB = Math.max(0, toNum(bot.cfg.maxBet, 0));
        if (minB > 0) amt = Math.max(amt, minB);
        if (maxB > 0) amt = Math.min(amt, maxB);
        return Number(amt.toFixed(8));
    }

    function isAtBaseBet(amount) {
        const base = applyMinMaxBet(bot.cfg.baseBet);
        return Math.abs(applyMinMaxBet(amount) - base) <= 1e-8;
    }

    function advanceChanceCycle(resetToBase) {
        if (!isChanceArrayActive()) {
            bot.chanceArrayIdx = 0;
            return;
        }
        if (resetToBase) {
            bot.chanceArrayIdx = 0;
            return;
        }
        bot.chanceArrayIdx = (bot.chanceArrayIdx + 1) % bot.cfg.chanceArray.length;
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

    function showToast(msg, tone) {
        const el = document.getElementById("oxd-toast");
        if (!el) return;
        el.textContent = msg;
        el.className = "m3-snackbar show " + (tone || "info");
        if (bot.toastTimer) clearTimeout(bot.toastTimer);
        bot.toastTimer = setTimeout(() => {
            el.className = "m3-snackbar";
        }, 2000);
    }

    function setHeaderNote(text, tone) {
        const el = document.getElementById("oxd-hdr-note");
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
                bot.cfg.baseBet = Math.max(CONFIG.minStakeFloor, toNum(p.cfg.baseBet, 0.0001));
                bot.cfg.wagerBaseBet = Math.max(CONFIG.minStakeFloor, toNum(p.cfg.wagerBaseBet, bot.cfg.baseBet));
                bot.cfg.wagerCap = Math.max(1, Math.min(20, Math.floor(toNum(p.cfg.wagerCap, CONFIG.defaultWagerCap))));
                bot.cfg.chance = clamp(toNum(p.cfg.chance, 49.5), 0.01, 98);
                bot.cfg.randomChance = typeof p.cfg.randomChance === "boolean" ? p.cfg.randomChance : true;
                bot.cfg.chanceMin = clamp(toNum(p.cfg.chanceMin, 35), 0.01, 98);
                bot.cfg.chanceMax = clamp(toNum(p.cfg.chanceMax, 65), 0.01, 98);
                bot.cfg.chanceArrayRaw = typeof p.cfg.chanceArrayRaw === "string" ? p.cfg.chanceArrayRaw : "1,2,3,4,5";
                bot.cfg.chanceArray = parseChanceArray(bot.cfg.chanceArrayRaw);
                bot.cfg.conditionMode = ["above", "below", "random"].includes(p.cfg.conditionMode) ? p.cfg.conditionMode : "random";
                bot.cfg.minBet = Math.max(0, toNum(p.cfg.minBet, 0));
                bot.cfg.maxBet = Math.max(0, toNum(p.cfg.maxBet, 0));
                bot.cfg.onLossAction = p.cfg.onLossAction === "reset" ? "reset" : "increase";
                bot.cfg.onLossPct = Math.max(0, toNum(p.cfg.onLossPct, 100));
                bot.cfg.lossStreakReq = Math.max(0, Math.floor(toNum(p.cfg.lossStreakReq, 2)));
                bot.cfg.lossStreakType = p.cfg.lossStreakType === "win" ? "win" : "loss";
                bot.cfg.onWinAction = p.cfg.onWinAction === "increase" ? "increase" : "reset";
                bot.cfg.onWinPct = Math.max(0, toNum(p.cfg.onWinPct, 0));
                bot.cfg.winStreakReq = Math.max(0, Math.floor(toNum(p.cfg.winStreakReq, 2)));
                bot.cfg.winStreakType = p.cfg.winStreakType === "loss" ? "loss" : "win";
                bot.cfg.resetBaseOnProfit = Math.max(0, toNum(p.cfg.resetBaseOnProfit, 0));
                bot.cfg.targetProfit = Math.max(0, toNum(p.cfg.targetProfit, 0));
                bot.cfg.stopLoss = Math.max(0, toNum(p.cfg.stopLoss, 0));
                if (typeof p.cfg.luaScript === "string") bot.cfg.luaScript = p.cfg.luaScript;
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

    function flushLogs() {
        logRafId = null;
        const box = document.getElementById("p-logs");
        if (!box || logQueue.length === 0) return;

        const batch = logQueue.splice(0, logQueue.length);
        const frag = document.createDocumentFragment();

        for (const item of batch) {
            const html =
                `<span class="c-no">${item.noRoll}</span>` +
                `<span class="c-rule">${item.mode}</span>` +
                `<span class="c-bet">${item.betAmt}</span>` +
                `<span class="c-tgt">${item.rollVal}</span>` +
                `<span class="c-res" title="${String(item.result).replace(/"/g, "&quot;")}">${item.result}</span>`;

            const existing = item.key ? box.querySelector(`[data-key="${CSS.escape(String(item.key))}"]`) : null;
            if (existing) {
                existing.className = "m3-log-row " + (item.tone || "info");
                existing.innerHTML = html;
                continue;
            }
            const row = document.createElement("div");
            row.className = "m3-log-row " + (item.tone || "info");
            if (item.key) row.setAttribute("data-key", String(item.key));
            row.innerHTML = html;
            frag.appendChild(row);
        }

        box.prepend(frag);
        while (box.children.length > CONFIG.maxLogs) box.removeChild(box.lastChild);
    }

    function upsertLogRow(key, noRoll, mode, betAmt, rollVal, result, tone) {
        logQueue.push({ key, noRoll, mode, betAmt, rollVal, result, tone });
        if (!logRafId) {
            logRafId = requestAnimationFrame(flushLogs);
        }
    }

    async function loadFengari() {
        if (window.fengari) return window.fengari;
        if (fengariPromise) return fengariPromise;

        fengariPromise = (async () => {
            for (const url of CONFIG.fengariUrls) {
                try {
                    await new Promise((resolve, reject) => {
                        const s = document.createElement("script");
                        s.src = url;
                        s.async = true;
                        s.onload = resolve;
                        s.onerror = () => reject(new Error("fail"));
                        document.head.appendChild(s);
                        setTimeout(() => reject(new Error("timeout")), 10000);
                    });
                    let waited = 0;
                    while (!window.fengari && waited < 3000) {
                        await new Promise(r => setTimeout(r, 100));
                        waited += 100;
                    }
                    if (window.fengari) return window.fengari;
                } catch (_) {}
            }
            fengariPromise = null;
            throw new Error("Fengari failed to load");
        })();

        return fengariPromise;
    }

    class FengariEngine {
        constructor(fengari) {
            this.fengari = fengari;
            this.lua = fengari.lua;
            this.lauxlib = fengari.lauxlib;
            this.lualib = fengari.lualib;
            this.interop = fengari.interop;
            this.to_luastring = fengari.to_luastring;
            this.tojsstring =
                fengari.tojsstring ||
                fengari.lua_tojsstring ||
                (fengari.lua && fengari.lua.lua_tojsstring) ||
                (s => String(s ?? ""));

            this.L = this.fengari.L;
            if (!this.L) {
                this.L = this.lauxlib.luaL_newstate();
                this.lualib.luaL_openlibs(this.L);
            }
            this._registerNativeFunctions();
        }

        readStringAt(idx) {
            const lua = this.lua;
            const L = this.L;
            if (typeof lua.lua_tojsstring === "function") {
                return lua.lua_tojsstring(L, idx);
            }
            if (typeof lua.lua_tolstring === "function") {
                const raw = lua.lua_tolstring(L, idx, {});
                return this.tojsstring(raw);
            }
            return "";
        }

        _registerNativeFunctions() {
            const lua = this.lua;
            const interop = this.interop;
            const pushJsFn = (name, fn) => {
                interop.push(this.L, (...args) => fn(...args));
                lua.lua_setglobal(this.L, this.to_luastring(name));
            };

            pushJsFn("print", (...args) => {
                upsertLogRow("lua_" + (++bot.seq), bot.seq, "LUA", "-", "-", args.map(a => String(a ?? "")).join(" "), "info");
                return null;
            });
            pushJsFn("stop", () => {
                bot.luaStopIfWin = false;
                stopBotNow("lua stop()");
                return null;
            });
            pushJsFn("stopifwin", () => {
                bot.luaStopIfWin = true;
                return null;
            });
            pushJsFn("getbalance", () => bot.realBalance || 0);
            pushJsFn("resetpartialprofit", () => {
                bot.luaPartialProfit = 0;
                this.setGlobal("partialprofit", 0);
                return null;
            });
            pushJsFn("resetstats", () => {
                bot.stats = { rolls: 0, wins: 0, losses: 0, wagered: 0, profit: 0, rateHits: 0 };
                bot.luaPartialProfit = 0;
                bot.winStreak = 0;
                bot.lossStreak = 0;
                bot.maxWinStreak = 0;
                bot.maxLossStreak = 0;
                bot.maxProfit = 0;
                bot.maxDrop = 0;
                updateStatsDisplay();
                return null;
            });
            pushJsFn("pause", () => {
                bot.isPaused = true;
                setHeaderNote("paused", "warn");
                toggleStartStop(true);
                return null;
            });
            pushJsFn("resetseed", () => {
                bot.clientSeed = Math.random().toString(36).slice(2, 18);
                return null;
            });
            pushJsFn("calcfibo", (level, base, step) => {
                let fibno = toNum(base, 0);
                let temp = 0;
                let prevfibno = 0;
                const lv = Math.floor(toNum(level, 0));
                if (lv === 0) return fibno;
                for (let j = 0; j < lv - 1; j++) {
                    temp = fibno;
                    fibno = fibno + (prevfibno * toNum(step, 1));
                    prevfibno = temp;
                }
                return fibno;
            });
        }

        setGlobal(name, value) {
            const lua = this.lua;
            const L = this.L;
            if (typeof value === "number") lua.lua_pushnumber(L, value);
            else if (typeof value === "boolean") lua.lua_pushboolean(L, value);
            else if (typeof value === "string") lua.lua_pushstring(L, this.to_luastring(value));
            else lua.lua_pushnil(L);
            lua.lua_setglobal(L, this.to_luastring(name));
        }

        getGlobal(name) {
            const lua = this.lua;
            const L = this.L;
            lua.lua_getglobal(L, this.to_luastring(name));
            const t = lua.lua_type(L, -1);
            let val = null;
            if (t === lua.LUA_TNUMBER) val = lua.lua_tonumber(L, -1);
            else if (t === lua.LUA_TBOOLEAN) val = lua.lua_toboolean(L, -1);
            else if (t === lua.LUA_TSTRING) val = this.readStringAt(-1);
            lua.lua_pop(L, 1);
            return val;
        }

        getGlobalType(name) {
            const lua = this.lua;
            const L = this.L;
            lua.lua_getglobal(L, this.to_luastring(name));
            const t = lua.lua_type(L, -1);
            lua.lua_pop(L, 1);
            return t;
        }

        doString(code) {
            const lua = this.lua;
            const L = this.L;
            const lauxlib = this.lauxlib;
            if (typeof lauxlib.luaL_loadstring === "function") {
                const status = lauxlib.luaL_loadstring(L, this.to_luastring(code));
                if (status !== lua.LUA_OK) {
                    const err = this.readStringAt(-1);
                    lua.lua_pop(L, 1);
                    throw new Error("Lua load: " + err);
                }
            } else if (typeof this.fengari.load === "function") {
                const fn = this.fengari.load(code);
                if (!fn) throw new Error("Lua load failed");
                fn();
                return;
            } else {
                throw new Error("Fengari loader missing");
            }
            const callStatus = lua.lua_pcall(L, 0, 0, 0);
            if (callStatus !== lua.LUA_OK) {
                const err = this.readStringAt(-1);
                lua.lua_pop(L, 1);
                throw new Error("Lua run: " + err);
            }
        }
    }

    async function initLuaScript(code) {
        const fengari = await loadFengari();
        const engine = new FengariEngine(fengari);
        engine.setGlobal("balance", bot.realBalance || 0);
        engine.doString(`
            profit = 0
            currentprofit = 0
            previousbet = 0
            nextbet = 0
            chance = 49.5
            bethigh = true
            win = false
            bets = 0
            wins = 0
            losses = 0
            currentstreak = 0
            losestreak = 0
            streakdrop = 0
            partialprofit = 0
            profitdrop = 0
            balancedrop = 0
            info = ""
        `);
        engine.doString(code);
        if (engine.getGlobalType("dobet") !== engine.lua.LUA_TFUNCTION) {
            throw new Error("Lua script needs function dobet()");
        }
        bot.luaEngine = engine;
        bot.luaStopIfWin = false;
        bot.luaPartialProfit = toNum(engine.getGlobal("partialprofit"), 0);
        const basebet = toNum(engine.getGlobal("basebet"), bot.cfg.baseBet);
        const nextbet = toNum(engine.getGlobal("nextbet"), basebet);
        const ch = clamp(toNum(engine.getGlobal("chance"), 49.5), 0.01, 98);
        const bh = engine.getGlobal("bethigh") !== false;
        bot.currentBet = applyMinMaxBet(nextbet);
        bot.previousBet = bot.currentBet;
        bot.lastChance = ch;
        bot.cfg.conditionMode = bh ? "above" : "below";
        bot.luaInfo = String(engine.getGlobal("info") || "");
    }

    function callLuaDobet() {
        const engine = bot.luaEngine;
        if (!engine) return;
        const s = bot.stats;
        engine.setGlobal("balance", bot.realBalance || 0);
        engine.setGlobal("profit", s.profit);
        engine.setGlobal("currentprofit", bot.currentProfit);
        engine.setGlobal("win", Boolean(bot.lastWin));
        engine.setGlobal("previousbet", bot.previousBet);
        engine.setGlobal("chance", bot.lastChance);
        engine.setGlobal("bethigh", bot.cfg.conditionMode !== "below");
        engine.setGlobal("bets", s.rolls);
        engine.setGlobal("wins", s.wins);
        engine.setGlobal("losses", s.losses);
        engine.setGlobal("currentstreak", s.wins ? (bot.winStreak || -bot.lossStreak) : -bot.lossStreak);
        engine.setGlobal("losestreak", -bot.maxLossStreak);
        engine.setGlobal("streakdrop", bot.lossStreak);
        engine.setGlobal("partialprofit", bot.luaPartialProfit);
        engine.setGlobal("profitdrop", Math.max(0, bot.maxProfit - s.profit));
        engine.setGlobal("balancedrop", bot.maxDrop);

        engine.doString(`if type(dobet) == "function" then dobet() end`);

        const nb = engine.getGlobal("nextbet");
        const ch = engine.getGlobal("chance");
        const bh = engine.getGlobal("bethigh");
        const info = engine.getGlobal("info");
        const pp = engine.getGlobal("partialprofit");

        if (nb !== null && nb !== undefined) bot.currentBet = applyMinMaxBet(toNum(nb, bot.cfg.baseBet));
        if (ch !== null && ch !== undefined) bot.lastChance = clamp(toNum(ch, 49.5), 0.01, 98);
        if (typeof bh === "boolean") bot.cfg.conditionMode = bh ? "above" : "below";
        if (pp !== null && pp !== undefined) bot.luaPartialProfit = toNum(pp, bot.luaPartialProfit);
        bot.luaInfo = String(info || "");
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

    async function gqlRequest(query, variables) {
        const token = getAuthToken();
        const res = await fetch(CONFIG.graphqlUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "x-access-token": token
            },
            body: JSON.stringify({ query, variables })
        });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = { message: text }; }
        return { ok: res.ok, status: res.status, json };
    }

    async function syncUserInfo() {
        const token = getAuthToken();
        if (!token) return null;
        try {
            const { ok, json } = await gqlRequest(
                "query{user{name balances{available{amount currency}}}}",
                {}
            );
            const user = ok && json && json.data && json.data.user;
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

    function updateStatsDisplay() {
        const set = (id, v) => {
            const el = document.getElementById(id);
            if (el) el.textContent = v;
        };
        const cap = getWagerCap();
        const elapsed = bot.startTime ? Math.max(0.1, (Date.now() - bot.startTime) / 1000) : 0;
        const rps = elapsed ? (bot.stats.rolls / elapsed).toFixed(1) : "0.0";
        const sign = bot.stats.profit >= 0 ? "+" : "-";
        const arrTag = !bot.luaMode && !bot.wagerMode && isChanceArrayActive()
            ? ` [${(bot.chanceArrayIdx % bot.cfg.chanceArray.length) + 1}/${bot.cfg.chanceArray.length}]`
            : "";
        const modeTag = bot.wagerMode ? `WAGER ${bot.wagerInFlight}/${cap}` : (bot.luaMode ? "LUA" : "");
        set("dice-last-roll", `${bot.lastRoll} (${bot.lastChance.toFixed(2)}%${arrTag}${modeTag ? " · " + modeTag : ""})`);
        set("st-balance", bot.realBalance.toFixed(8));
        set("st-wagered", bot.stats.wagered.toFixed(8));
        set("st-profit", sign + Math.abs(bot.stats.profit).toFixed(8));
        set("st-nextbet", (bot.wagerMode ? bot.cfg.wagerBaseBet : applyMinMaxBet(bot.currentBet || bot.cfg.baseBet)).toFixed(8));
        set("st-wl", `${bot.stats.wins}/${bot.stats.losses}`);
        set("st-speed", rps + " r/s");
        set("st-limit", String(bot.stats.rateHits));
        set("wg-inflight", `${bot.wagerInFlight} / ${cap}`);
        set("rl-user-tag", bot.stakeUser ? `@${bot.stakeUser}` : "NO-USER");
        set("acc-user-val", bot.stakeUser ? `@${bot.stakeUser}` : "Not synced");
    }

    function toggleStartStop(running) {
        const st = document.getElementById("botStatus");
        const bStart = document.getElementById("p-start");
        const bPause = document.getElementById("p-pause");
        const bStop = document.getElementById("p-stop");
        const bWStart = document.getElementById("wg-start");
        const bWStop = document.getElementById("wg-stop");
        if (st) {
            st.textContent = running ? (bot.isPaused ? "PAUSED" : (bot.isRateLimited ? "LIMIT" : (bot.wagerMode ? "WAGER" : "RUN"))) : "STOP";
            st.style.color = running ? (bot.isPaused || bot.isRateLimited ? "#FBBF24" : "#34D399") : "#FCA5A5";
        }
        if (bStart) bStart.disabled = running && !bot.isPaused;
        if (bPause) bPause.disabled = !running;
        if (bStop) bStop.disabled = !running;
        if (bWStart) bWStart.disabled = running && !bot.isPaused;
        if (bWStop) bWStop.disabled = !running || !bot.wagerMode;
        updateStatsDisplay();
    }

    function stopBotNow(reason) {
        bot.isRunning = false;
        bot.isPaused = false;
        bot.isRateLimited = false;
        bot.wagerMode = false;
        bot.busy = false;
        setHeaderNote("");
        if (bot.loopTimer) clearTimeout(bot.loopTimer);
        bot.loopTimer = null;
        toggleStartStop(false);
        upsertLogRow("stop", bot.stats.rolls || "-", "STOP", "-", "-", reason, "info");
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
            upsertLogRow("rl_" + now, bot.stats.rolls || "-", "LIMIT", "-", "-", "auto resume " + (delay / 1000).toFixed(1) + "s", "info");
        }
    }

    function checkProfitStopLimits() {
        const tp = Math.max(0, toNum(bot.cfg.targetProfit, 0));
        const sl = Math.max(0, toNum(bot.cfg.stopLoss, 0));
        if (tp > 0 && bot.stats.profit >= tp) {
            stopBotNow("target profit");
            return true;
        }
        if (sl > 0 && bot.stats.profit <= -Math.abs(sl)) {
            stopBotNow("stop loss");
            return true;
        }
        return false;
    }

    function fireSingleWagerBet() {
        if (!bot.isRunning || !bot.wagerMode || bot.isPaused || !hasActiveLicense()) return;
        if (bot.isRateLimited && Date.now() < bot.rateLimitUntil) return;
        if (bot.isRateLimited) {
            bot.isRateLimited = false;
            setHeaderNote(`wager ${getWagerCap()}x`);
            toggleStartStop(true);
        }

        const amount = Math.max(CONFIG.minStakeFloor, toNum(bot.cfg.wagerBaseBet, 0.0001));
        const condition = "below";
        const chance = CONFIG.wagerChance;
        const target = chanceToTarget(chance, condition);
        const currency = String(bot.selectedCurrency || CONFIG.defaultCurrency).toLowerCase();

        bot.lastChance = chance;
        bot.wagerInFlight++;
        updateStatsDisplay();

        gqlRequest(DICE_BET_MUTATION, {
            amount,
            target,
            condition,
            currency,
            identifier: randomIdentifier(21)
        }).then(({ ok, status, json }) => {
            if (isRateLimitError(status, json)) {
                triggerRateLimitResume(CONFIG.rateLimitCooldownMs);
                return;
            }
            const roll = ok && json && json.data && json.data.diceRoll;
            if (!roll) {
                const errMsg = String((json && json.errors && json.errors[0] && json.errors[0].message) || ("HTTP " + status)).slice(0, 32);
                upsertLogRow("werr_" + (++bot.seq), bot.seq, "W-ERR", amount.toFixed(4), "-", errMsg, "loss");
                return;
            }
            const payout = toNum(roll.payout, 0);
            const pnl = payout - amount;
            const isWin = pnl > 0;
            const rollNum = roll.state && roll.state.result !== undefined ? Number(roll.state.result).toFixed(2) : "-";

            bot.lastRoll = rollNum;
            bot.stats.rolls++;
            bot.stats.wagered += amount;
            bot.stats.profit += pnl;
            if (isWin) bot.stats.wins++;
            else bot.stats.losses++;
            bot.realBalance = Math.max(0, bot.realBalance + pnl);

            const seq = ++bot.seq;
            const label = (pnl >= 0 ? "+" : "-") + Math.abs(pnl).toFixed(4);
            upsertLogRow("w_" + seq, seq, "WAGER", amount.toFixed(4), rollNum, label, isWin ? "win" : "loss");
        }).catch(err => {
            upsertLogRow("wnet_" + (++bot.seq), bot.seq, "W-NET", "-", "-", (err && err.message) || "fetch err", "loss");
        }).finally(() => {
            bot.wagerInFlight = Math.max(0, bot.wagerInFlight - 1);
            updateStatsDisplay();
            if (bot.isRunning && bot.wagerMode && !bot.isPaused) {
                if (checkProfitStopLimits()) return;
                pumpWagerQueue();
            }
        });
    }

    function pumpWagerQueue() {
        if (!bot.isRunning || !bot.wagerMode || bot.isPaused) return;
        if (bot.isRateLimited && Date.now() < bot.rateLimitUntil) {
            if (bot.loopTimer) clearTimeout(bot.loopTimer);
            bot.loopTimer = setTimeout(pumpWagerQueue, 300);
            return;
        }
        const cap = getWagerCap();
        while (bot.isRunning && bot.wagerMode && !bot.isPaused && bot.wagerInFlight < cap) {
            fireSingleWagerBet();
        }
    }

    function streakMatches(reqCount, reqType) {
        const req = Math.max(0, Math.floor(toNum(reqCount, 0)));
        const current = reqType === "win" ? bot.winStreak : bot.lossStreak;
        if (current <= 0) return false;
        if (req <= 1) return true;
        return current % req === 0;
    }

    function applyBetRules(isWin) {
        if (isWin) {
            bot.winStreak++;
            bot.lossStreak = 0;
            if (bot.winStreak > bot.maxWinStreak) bot.maxWinStreak = bot.winStreak;
        } else {
            bot.lossStreak++;
            bot.winStreak = 0;
            if (bot.lossStreak > bot.maxLossStreak) bot.maxLossStreak = bot.lossStreak;
        }

        const resetStep = Math.max(0, toNum(bot.cfg.resetBaseOnProfit, 0));
        if (resetStep > 0 && (bot.stats.profit - bot.lastProfitResetMark) >= resetStep) {
            bot.lastProfitResetMark = bot.stats.profit;
            bot.currentBet = applyMinMaxBet(bot.cfg.baseBet);
            advanceChanceCycle(true);
            return "RST-P";
        }

        if (!isWin && streakMatches(bot.cfg.lossStreakReq, bot.cfg.lossStreakType)) {
            if (bot.cfg.onLossAction === "reset") {
                bot.currentBet = applyMinMaxBet(bot.cfg.baseBet);
                advanceChanceCycle(true);
                return `L${bot.lossStreak}-RST`;
            }
            const mult = 1 + (Math.max(0, toNum(bot.cfg.onLossPct, 0)) / 100);
            bot.currentBet = applyMinMaxBet(bot.currentBet * mult);
            advanceChanceCycle(false);
            return `L${bot.lossStreak}+`;
        }

        if (isWin && streakMatches(bot.cfg.winStreakReq, bot.cfg.winStreakType)) {
            if (bot.cfg.onWinAction === "increase") {
                const mult = 1 + (Math.max(0, toNum(bot.cfg.onWinPct, 0)) / 100);
                bot.currentBet = applyMinMaxBet(bot.currentBet * mult);
                advanceChanceCycle(false);
                return `W${bot.winStreak}+`;
            }
            bot.currentBet = applyMinMaxBet(bot.cfg.baseBet);
            advanceChanceCycle(true);
            return `W${bot.winStreak}-RST`;
        }

        if (!isAtBaseBet(bot.currentBet)) {
            advanceChanceCycle(false);
        } else {
            advanceChanceCycle(true);
        }

        return isWin ? `W${bot.winStreak}` : `L${bot.lossStreak}`;
    }

    function scheduleNextRoll(delayMs) {
        if (bot.loopTimer) clearTimeout(bot.loopTimer);
        if (!bot.isRunning || bot.isPaused || bot.wagerMode) return;
        bot.loopTimer = setTimeout(stepDice, delayMs);
    }

    async function stepDice() {
        if (!bot.isRunning || bot.isPaused || bot.wagerMode || bot.busy || !hasActiveLicense()) return;
        if (!getAuthToken()) {
            stopBotNow("missing token");
            return;
        }
        if (bot.isRateLimited) {
            if (Date.now() < bot.rateLimitUntil) {
                scheduleNextRoll(250);
                return;
            }
            bot.isRateLimited = false;
            setHeaderNote("");
            toggleStartStop(true);
        }

        bot.busy = true;
        try {
            const amount = applyMinMaxBet(bot.currentBet || bot.cfg.baseBet);
            const condition = bot.luaMode
                ? (bot.cfg.conditionMode === "below" ? "below" : "above")
                : resolveCondition();
            const chance = bot.luaMode
                ? clamp(toNum(bot.lastChance, bot.cfg.chance), 0.01, 98)
                : resolveChance();
            const target = chanceToTarget(chance, condition);
            const currency = String(bot.selectedCurrency || CONFIG.defaultCurrency).toLowerCase();
            bot.lastChance = chance;
            bot.previousBet = amount;

            const { ok, status, json } = await gqlRequest(DICE_BET_MUTATION, {
                amount,
                target,
                condition,
                currency,
                identifier: randomIdentifier(21)
            });

            if (isRateLimitError(status, json)) {
                triggerRateLimitResume(CONFIG.rateLimitCooldownMs);
                scheduleNextRoll(CONFIG.rateLimitCooldownMs);
                return;
            }

            const roll = ok && json && json.data && json.data.diceRoll;
            if (!roll) {
                const errMsg = String((json && json.errors && json.errors[0] && json.errors[0].message) || ("HTTP " + status)).slice(0, 32);
                upsertLogRow("err_" + (++bot.seq), bot.seq, "ERR", amount.toFixed(4), "-", errMsg, "loss");
                scheduleNextRoll(700);
                return;
            }

            const payout = toNum(roll.payout, 0);
            const pnl = payout - amount;
            const isWin = pnl > 0;
            const rollNum = roll.state && roll.state.result !== undefined ? Number(roll.state.result).toFixed(2) : "-";

            bot.lastRoll = rollNum;
            bot.currentProfit = pnl;
            bot.lastWin = isWin;
            bot.stats.rolls++;
            bot.stats.wagered += amount;
            bot.stats.profit += pnl;
            bot.luaPartialProfit += pnl;
            if (isWin) bot.stats.wins++;
            else bot.stats.losses++;

            if (bot.stats.profit > bot.maxProfit) bot.maxProfit = bot.stats.profit;
            const drop = bot.maxProfit - bot.stats.profit;
            if (drop > bot.maxDrop) bot.maxDrop = drop;

            bot.realBalance = Math.max(0, bot.realBalance + pnl);

            let modeTag;
            if (bot.luaMode && bot.luaEngine) {
                callLuaDobet();
                modeTag = bot.luaInfo ? bot.luaInfo.slice(0, 10) : (isWin ? "LUA-W" : "LUA-L");
            } else {
                modeTag = applyBetRules(isWin);
            }

            const seq = ++bot.seq;
            const label = (pnl >= 0 ? "+" : "-") + Math.abs(pnl).toFixed(4);
            upsertLogRow("r_" + seq, seq, modeTag, amount.toFixed(4), rollNum, label, isWin ? "win" : "loss");
            updateStatsDisplay();

            if (bot.luaStopIfWin && isWin) {
                bot.luaStopIfWin = false;
                stopBotNow("lua stopifwin");
                return;
            }
            if (checkProfitStopLimits()) return;
        } catch (err) {
            upsertLogRow("net_" + (++bot.seq), bot.seq, "NET", "-", "-", (err && err.message) || "fetch err", "loss");
            if (bot.luaMode) {
                stopBotNow("lua error");
                return;
            }
            triggerRateLimitResume(CONFIG.rateLimitCooldownMs);
        } finally {
            bot.busy = false;
        }

        scheduleNextRoll(CONFIG.stepDelayMs);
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

        if (!document.getElementById("m3-dice-style")) {
            const st = document.createElement("style");
            st.id = "m3-dice-style";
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
                .m3-tabs button { flex:1; height:42px; background:none; border:none; color:var(--muted); font-weight:600; font-size:11.5px; cursor:pointer; position:relative; padding:0 4px; }
                .m3-tabs button.active { color:var(--accent); background:var(--accent-soft); }
                .m3-tabs button.active::after { content:""; position:absolute; left:0; right:0; bottom:0; height:3px; background:var(--accent); }
                #bot-body { flex:1; min-height:0; display:flex; flex-direction:column; overflow:hidden; }
                .m3-page { flex:1; min-height:0; display:flex; flex-direction:column; gap:10px; overflow-y:auto; -webkit-overflow-scrolling:touch; padding:12px; }
                .m3-card { background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:11px 13px; flex-shrink:0; box-shadow:0 1px 2px rgba(15,23,42,.04); }
                .m3-live-card { padding:12px 14px; background:var(--live-bg); border-color:var(--live-border); display:flex; justify-content:space-between; align-items:center; gap:12px; }
                .m3-live-card b { font-size:16px; color:var(--accent); font-variant-numeric:tabular-nums; }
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
                .m3-log-hdr, .m3-log-row { display:grid; grid-template-columns:minmax(36px,46px) minmax(56px,72px) minmax(60px,78px) minmax(52px,66px) minmax(0,1fr); gap:6px; padding:7px 10px; font-size:11px; font-variant-numeric:tabular-nums; align-items:center; }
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
                .m3-field input, .m3-field select, .m3-field textarea { width:100%; box-sizing:border-box; background:var(--input-bg); color:var(--text); border:1px solid var(--border); border-radius:8px; font-size:13px; }
                .m3-field input:disabled, .m3-field input[readonly] { opacity:.75; background:var(--surface-2); cursor:not-allowed; }
                .m3-field input, .m3-field select { height:40px; padding:0 11px; }
                .m3-field textarea { min-height:280px; padding:10px 11px; font-family:ui-monospace,Consolas,monospace; font-size:11.5px; line-height:1.45; resize:vertical; }
                .m3-check { display:flex; align-items:center; gap:8px; color:var(--text); font-size:12px; font-weight:600; cursor:pointer; }
                .m3-check input { width:18px; height:18px; }
                .m3-lic-row { display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; font-size:12px; }
                .m3-lic-badge { padding:3px 9px; border-radius:6px; font-size:10.5px; font-weight:700; }
                .m3-lic-badge.ok { background:#DCFCE7; color:#15803D; }
                .m3-lic-badge.err { background:#FEE2E2; color:#B91C1C; }
                .m3-lic-badge.idle { background:var(--surface-2); color:var(--muted); }
                .m3-lua-note { color:var(--muted); font-size:11px; line-height:1.45; }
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
                    <span class="m3-title">Orion X Dice</span>
                    <span id="botStatus" class="m3-status" style="color:#FCA5A5;">STOP</span>
                    <span id="rl-user-tag" class="m3-meta-tag">NO-USER</span>
                </div>
                <div class="m3-app-right">
                    <span id="oxd-hdr-note" class="m3-chip"></span>
                    <button id="btn-layout" class="m3-icon-btn" type="button">WIN</button>
                    <button id="btn-minimize" class="m3-icon-btn" type="button">_</button>
                </div>
            </div>
            <div id="oxd-toast" class="m3-snackbar"></div>
            <div id="bot-body">
                <div class="m3-tabs">
                    <button id="oxd-tab-main" class="active" type="button">Main</button>
                    <button id="oxd-tab-cfg" type="button">Config</button>
                    <button id="oxd-tab-wager" type="button">Wager</button>
                    <button id="oxd-tab-lua" type="button">Lua</button>
                    <button id="oxd-tab-acc" type="button">Account</button>
                </div>
                <div class="m3-page" id="oxd-page-main">
                    <div class="m3-card m3-live-card">
                        <span style="color:var(--muted);font-weight:600;">Last Roll</span>
                        <b id="dice-last-roll">-</b>
                    </div>
                    <div class="m3-card m3-kpi">
                        <div><span>Bal</span><b id="st-balance">0.00000000</b></div>
                        <div><span>Wager</span><b id="st-wagered">0.00000000</b></div>
                        <div><span>Profit</span><b id="st-profit">+0.00000000</b></div>
                        <div><span>Next Bet</span><b id="st-nextbet">0.00000000</b></div>
                        <div><span>W/L</span><b id="st-wl">0/0</b></div>
                        <div><span>Speed</span><b id="st-speed">0.0 r/s</b></div>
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
                            <span>No</span><span>Rule</span><span>Bet</span><span>Roll</span><span>Result</span>
                        </div>
                        <div class="m3-log" id="p-logs"></div>
                    </div>
                </div>
                <div class="m3-page" id="oxd-page-cfg" style="display:none;">
                    <div class="m3-section">Base, Chance Array, Random &amp; Min/Max</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">Basebet
                                <input id="dc-basebet" type="number" step="0.00000001" min="0.00000001" value="${bot.cfg.baseBet}">
                            </label>
                            <label class="m3-field">Chance Fixed (%)
                                <input id="dc-chance" type="number" step="0.01" min="0.01" max="98" value="${bot.cfg.chance}">
                            </label>
                            <label class="m3-field">Chance Min (%)
                                <input id="dc-chance-min" type="number" step="0.5" min="0.01" max="98" value="${bot.cfg.chanceMin}">
                            </label>
                            <label class="m3-field">Chance Max (%)
                                <input id="dc-chance-max" type="number" step="0.5" min="0.01" max="98" value="${bot.cfg.chanceMax}">
                            </label>
                            <label class="m3-field" style="grid-column:1 / -1;">Chance Array (0 = pakai Min-Max)
                                <input id="dc-chance-arr" type="text" placeholder="1,2,3,4,5 atau 0" value="${bot.cfg.chanceArrayRaw}">
                            </label>
                            <label class="m3-field">Min Bet (0=off)
                                <input id="dc-minbet" type="number" step="0.00000001" min="0" value="${bot.cfg.minBet}">
                            </label>
                            <label class="m3-field">Max Bet (0=off)
                                <input id="dc-maxbet" type="number" step="0.00000001" min="0" value="${bot.cfg.maxBet}">
                            </label>
                            <label class="m3-field">Condition
                                <select id="dc-condition">
                                    <option value="random">Random (Over/Under)</option>
                                    <option value="above">Roll Over (Above)</option>
                                    <option value="below">Roll Under (Below)</option>
                                </select>
                            </label>
                            <label class="m3-check" style="margin-top:16px;">
                                <input id="dc-rand-chance" type="checkbox" ${bot.cfg.randomChance ? "checked" : ""}>
                                <span>Random Chance Min-Max</span>
                            </label>
                        </div>
                    </div>
                    <div class="m3-section">If Loss &amp; Streak Trigger</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">If Loss
                                <select id="dc-loss-act">
                                    <option value="increase">Increase %</option>
                                    <option value="reset">Reset</option>
                                </select>
                            </label>
                            <label class="m3-field">Loss Increase %
                                <input id="dc-loss-pct" type="number" step="1" min="0" value="${bot.cfg.onLossPct}">
                            </label>
                            <label class="m3-field">If Loss Active On (Modulo Streak)
                                <input id="dc-loss-streak-req" type="number" step="1" min="0" value="${bot.cfg.lossStreakReq}">
                            </label>
                            <label class="m3-field">Loss Streak Type
                                <select id="dc-loss-streak-type">
                                    <option value="loss">Loss Streak</option>
                                    <option value="win">Win Streak</option>
                                </select>
                            </label>
                        </div>
                    </div>
                    <div class="m3-section">If Win &amp; Streak Trigger</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">If Win
                                <select id="dc-win-act">
                                    <option value="reset">Reset</option>
                                    <option value="increase">Increase %</option>
                                </select>
                            </label>
                            <label class="m3-field">Win Increase %
                                <input id="dc-win-pct" type="number" step="1" min="0" value="${bot.cfg.onWinPct}">
                            </label>
                            <label class="m3-field">If Win Active On (Modulo Streak)
                                <input id="dc-win-streak-req" type="number" step="1" min="0" value="${bot.cfg.winStreakReq}">
                            </label>
                            <label class="m3-field">Win Streak Type
                                <select id="dc-win-streak-type">
                                    <option value="win">Win Streak</option>
                                    <option value="loss">Loss Streak</option>
                                </select>
                            </label>
                        </div>
                    </div>
                    <div class="m3-section">Reset &amp; Limits</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">Reset Basebet On Every Profit (0=off)
                                <input id="dc-rst-profit" type="number" step="0.0001" min="0" value="${bot.cfg.resetBaseOnProfit}">
                            </label>
                            <label class="m3-field">Target Profit (0=off)
                                <input id="dc-tp" type="number" step="0.0001" min="0" value="${bot.cfg.targetProfit}">
                            </label>
                            <label class="m3-field">Stop Loss (0=off)
                                <input id="dc-sl" type="number" step="0.0001" min="0" value="${bot.cfg.stopLoss}">
                            </label>
                        </div>
                    </div>
                    <button id="dc-save" class="m3-btn m3-tonal-sec" type="button">SAVE SETTINGS</button>
                </div>
                <div class="m3-page" id="oxd-page-wager" style="display:none;">
                    <div class="m3-section">Wager Flatbet (Fire &amp; Forget)</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">Chance (Locked)
                                <input id="wg-chance" type="text" value="99.98%" readonly disabled>
                            </label>
                            <label class="m3-field">In-Flight Cap (1-20)
                                <input id="wg-cap" type="number" step="1" min="1" max="20" value="${getWagerCap()}">
                            </label>
                            <label class="m3-field" style="grid-column:1 / -1;">Basebet (Flatbet)
                                <input id="wg-basebet" type="number" step="0.00000001" min="0.00000001" value="${bot.cfg.wagerBaseBet}">
                            </label>
                        </div>
                        <div class="m3-lic-row" style="margin-top:12px;margin-bottom:0;">
                            <span>Active In-Flight</span>
                            <b id="wg-inflight">0 / ${getWagerCap()}</b>
                        </div>
                    </div>
                    <div class="m3-btn-row" style="grid-template-columns:repeat(2,minmax(0,1fr));">
                        <button id="wg-start" class="m3-btn m3-filled-ok" type="button">START WAGER</button>
                        <button id="wg-stop" class="m3-btn m3-filled-err" type="button" disabled>STOP WAGER</button>
                    </div>
                </div>
                <div class="m3-page" id="oxd-page-lua" style="display:none;">
                    <div class="m3-section">Fengari Lua 5.3 Script</div>
                    <div class="m3-card">
                        <label class="m3-field">Script (empty = use JS Config)
                            <textarea id="lua-script" spellcheck="false"></textarea>
                        </label>
                        <div class="m3-lua-note" style="margin-top:8px;">
                            Globals: <code>balance</code>, <code>profit</code>, <code>currentprofit</code>, <code>partialprofit</code>, <code>win</code>, <code>previousbet</code>, <code>nextbet</code>, <code>chance</code>, <code>bethigh</code>, <code>bets</code>, <code>wins</code>, <code>losses</code>, <code>info</code>. Functions: <code>dobet()</code>, <code>stop()</code>, <code>stopifwin()</code>, <code>print()</code>, <code>getbalance()</code>, <code>resetpartialprofit()</code>, <code>resetstats()</code>, <code>resetseed()</code>, <code>calcfibo()</code>.
                        </div>
                    </div>
                    <div class="m3-btn-row" style="grid-template-columns:repeat(3,minmax(0,1fr));">
                        <button id="lua-load" class="m3-btn m3-filled-pri" type="button">LOAD LUA</button>
                        <button id="lua-default" class="m3-btn m3-tonal-sec" type="button">DEFAULT</button>
                        <button id="lua-clear" class="m3-btn m3-tonal-warn" type="button">CLEAR (JS)</button>
                    </div>
                </div>
                <div class="m3-page" id="oxd-page-acc" style="display:none;">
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
                    <div class="m3-section">API &amp; Currency</div>
                    <div class="m3-card">
                        <div class="m3-grid">
                            <label class="m3-field">Token <input id="p-token" type="password" placeholder="x-access-token"></label>
                            <label class="m3-field">Currency <select id="p-currency"><option value="usdt">USDT</option></select></label>
                        </div>
                        <div class="m3-lic-row" style="margin-top:10px;margin-bottom:0;">
                            <span>User: <b id="acc-user-val">Not synced</b></span>
                            <button id="acc-sync-btn" class="m3-btn m3-filled-pri" type="button" style="padding:0 14px;height:34px;">VALIDATE &amp; SYNC</button>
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

        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        setVal("dc-condition", bot.cfg.conditionMode);
        setVal("dc-loss-act", bot.cfg.onLossAction);
        setVal("dc-loss-streak-type", bot.cfg.lossStreakType);
        setVal("dc-win-act", bot.cfg.onWinAction);
        setVal("dc-win-streak-type", bot.cfg.winStreakType);
        setVal("lua-script", bot.cfg.luaScript);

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
            { btn: document.getElementById("oxd-tab-main"), page: document.getElementById("oxd-page-main") },
            { btn: document.getElementById("oxd-tab-cfg"), page: document.getElementById("oxd-page-cfg") },
            { btn: document.getElementById("oxd-tab-wager"), page: document.getElementById("oxd-page-wager") },
            { btn: document.getElementById("oxd-tab-lua"), page: document.getElementById("oxd-page-lua") },
            { btn: document.getElementById("oxd-tab-acc"), page: document.getElementById("oxd-page-acc") }
        ];
        tabs.forEach(t => {
            t.btn.onclick = () => {
                tabs.forEach(x => {
                    x.btn.classList.toggle("active", x === t);
                    x.page.style.display = x === t ? "flex" : "none";
                });
            };
        });

        const luaArea = document.getElementById("lua-script");
        document.getElementById("lua-load").onclick = async () => {
            bot.cfg.luaScript = luaArea ? luaArea.value : "";
            saveConfig(false);
            if (!bot.cfg.luaScript.trim()) {
                bot.luaMode = false;
                bot.luaEngine = null;
                updateStatsDisplay();
                showToast("Lua cleared -> JS mode", "info");
                return;
            }
            try {
                await initLuaScript(bot.cfg.luaScript);
                bot.luaMode = true;
                updateStatsDisplay();
                showToast("Lua loaded", "ok");
            } catch (err) {
                bot.luaMode = false;
                showToast(err.message || "Lua error", "err");
            }
        };
        document.getElementById("lua-default").onclick = () => {
            bot.cfg.luaScript = DEFAULT_LUA;
            if (luaArea) luaArea.value = DEFAULT_LUA;
            saveConfig(false);
            showToast("Default Lua restored", "info");
        };
        document.getElementById("lua-clear").onclick = () => {
            bot.cfg.luaScript = "";
            if (luaArea) luaArea.value = "";
            bot.luaMode = false;
            bot.luaEngine = null;
            saveConfig(false);
            updateStatsDisplay();
            showToast("Lua cleared -> JS mode", "info");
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

        const wgCapEl = document.getElementById("wg-cap");
        const wgBaseEl = document.getElementById("wg-basebet");
        if (wgCapEl) {
            wgCapEl.onchange = () => {
                bot.cfg.wagerCap = Math.max(1, Math.min(20, Math.floor(toNum(wgCapEl.value, CONFIG.defaultWagerCap))));
                wgCapEl.value = bot.cfg.wagerCap;
                saveConfig(false);
                updateStatsDisplay();
                if (bot.isRunning && bot.wagerMode && !bot.isPaused) {
                    setHeaderNote(`wager ${bot.cfg.wagerCap}x`);
                    pumpWagerQueue();
                }
            };
        }
        if (wgBaseEl) {
            wgBaseEl.onchange = () => {
                bot.cfg.wagerBaseBet = Math.max(CONFIG.minStakeFloor, toNum(wgBaseEl.value, 0.0001));
                saveConfig(false);
                updateStatsDisplay();
            };
        }

        document.getElementById("dc-save").onclick = () => {
            bot.cfg.baseBet = Math.max(CONFIG.minStakeFloor, toNum(document.getElementById("dc-basebet").value, 0.0001));
            bot.cfg.chance = clamp(toNum(document.getElementById("dc-chance").value, 49.5), 0.01, 98);
            bot.cfg.randomChance = Boolean(document.getElementById("dc-rand-chance").checked);
            bot.cfg.chanceMin = clamp(toNum(document.getElementById("dc-chance-min").value, 35), 0.01, 98);
            bot.cfg.chanceMax = clamp(toNum(document.getElementById("dc-chance-max").value, 65), 0.01, 98);
            bot.cfg.chanceArrayRaw = String(document.getElementById("dc-chance-arr").value ?? "0").trim();
            bot.cfg.chanceArray = parseChanceArray(bot.cfg.chanceArrayRaw);
            bot.chanceArrayIdx = 0;
            bot.cfg.conditionMode = ["above", "below", "random"].includes(document.getElementById("dc-condition").value)
                ? document.getElementById("dc-condition").value
                : "random";
            bot.cfg.minBet = Math.max(0, toNum(document.getElementById("dc-minbet").value, 0));
            bot.cfg.maxBet = Math.max(0, toNum(document.getElementById("dc-maxbet").value, 0));
            bot.cfg.onLossAction = document.getElementById("dc-loss-act").value === "reset" ? "reset" : "increase";
            bot.cfg.onLossPct = Math.max(0, toNum(document.getElementById("dc-loss-pct").value, 100));
            bot.cfg.lossStreakReq = Math.max(0, Math.floor(toNum(document.getElementById("dc-loss-streak-req").value, 2)));
            bot.cfg.lossStreakType = document.getElementById("dc-loss-streak-type").value === "win" ? "win" : "loss";
            bot.cfg.onWinAction = document.getElementById("dc-win-act").value === "increase" ? "increase" : "reset";
            bot.cfg.onWinPct = Math.max(0, toNum(document.getElementById("dc-win-pct").value, 0));
            bot.cfg.winStreakReq = Math.max(0, Math.floor(toNum(document.getElementById("dc-win-streak-req").value, 2)));
            bot.cfg.winStreakType = document.getElementById("dc-win-streak-type").value === "loss" ? "loss" : "win";
            bot.cfg.resetBaseOnProfit = Math.max(0, toNum(document.getElementById("dc-rst-profit").value, 0));
            bot.cfg.targetProfit = Math.max(0, toNum(document.getElementById("dc-tp").value, 0));
            bot.cfg.stopLoss = Math.max(0, toNum(document.getElementById("dc-sl").value, 0));
            bot.currentBet = applyMinMaxBet(bot.cfg.baseBet);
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

        document.getElementById("wg-start").onclick = async () => {
            if (bot.isRunning && !bot.isPaused) {
                showToast("Bot already running", "info");
                return;
            }
            const licOk = await verifyLicense();
            if (!licOk) {
                stopBotNow("license required");
                return;
            }
            const t = tokInput ? tokInput.value.trim() : "";
            if (t.length >= 10) saveToken(t);
            if (!getAuthToken()) {
                stopBotNow("missing token");
                return;
            }
            await syncUserInfo();

            bot.cfg.wagerBaseBet = Math.max(CONFIG.minStakeFloor, toNum(wgBaseEl ? wgBaseEl.value : bot.cfg.wagerBaseBet, 0.0001));
            bot.cfg.wagerCap = Math.max(1, Math.min(20, Math.floor(toNum(wgCapEl ? wgCapEl.value : bot.cfg.wagerCap, CONFIG.defaultWagerCap))));
            if (wgCapEl) wgCapEl.value = bot.cfg.wagerCap;
            saveConfig(false);

            logQueue = [];
            const logBox = document.getElementById("p-logs");
            if (logBox) logBox.innerHTML = "";

            bot.stats = { rolls: 0, wins: 0, losses: 0, wagered: 0, profit: 0, rateHits: 0 };
            bot.seq = 0;
            bot.wagerInFlight = 0;
            bot.wagerMode = true;
            bot.luaMode = false;
            bot.lastChance = CONFIG.wagerChance;
            bot.lastRoll = "-";
            bot.startTime = Date.now();
            bot.isRunning = true;
            bot.isPaused = false;
            bot.isRateLimited = false;
            bot.rateLimitUntil = 0;
            setHeaderNote(`wager ${bot.cfg.wagerCap}x`);
            toggleStartStop(true);
            pumpWagerQueue();
        };

        document.getElementById("wg-stop").onclick = () => {
            stopBotNow("wager stopped");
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
            if (luaArea) bot.cfg.luaScript = luaArea.value;
            saveConfig(false);

            logQueue = [];
            const logBox = document.getElementById("p-logs");
            if (logBox) logBox.innerHTML = "";

            bot.stats = { rolls: 0, wins: 0, losses: 0, wagered: 0, profit: 0, rateHits: 0 };
            bot.luaPartialProfit = 0;
            bot.wagerMode = false;
            bot.seq = 0;
            bot.winStreak = 0;
            bot.lossStreak = 0;
            bot.maxWinStreak = 0;
            bot.maxLossStreak = 0;
            bot.maxProfit = 0;
            bot.maxDrop = 0;
            bot.currentProfit = 0;
            bot.lastWin = false;
            bot.lastProfitResetMark = 0;
            bot.chanceArrayIdx = 0;
            bot.lastRoll = "-";
            bot.luaInfo = "";

            if (bot.cfg.luaScript.trim()) {
                try {
                    await initLuaScript(bot.cfg.luaScript);
                    bot.luaMode = true;
                } catch (err) {
                    stopBotNow(err.message || "lua init err");
                    return;
                }
            } else {
                bot.luaMode = false;
                bot.luaEngine = null;
                bot.lastChance = isChanceArrayActive()
                    ? bot.cfg.chanceArray[0]
                    : (bot.cfg.randomChance ? bot.cfg.chanceMin : bot.cfg.chance);
                bot.currentBet = applyMinMaxBet(bot.cfg.baseBet);
            }

            bot.previousBet = bot.currentBet;
            bot.startTime = Date.now();
            bot.isRunning = true;
            bot.isPaused = false;
            bot.isRateLimited = false;
            bot.rateLimitUntil = 0;
            setHeaderNote(bot.luaMode ? "lua pure" : "");
            toggleStartStop(true);
            stepDice();
        };

        document.getElementById("p-pause").onclick = () => {
            if (!bot.isRunning) return;
            bot.isPaused = !bot.isPaused;
            if (bot.isPaused) setHeaderNote("paused", "warn");
            else if (bot.wagerMode) {
                setHeaderNote(`wager ${getWagerCap()}x`);
                pumpWagerQueue();
            } else {
                setHeaderNote(bot.luaMode ? "lua pure" : "");
                scheduleNextRoll(CONFIG.stepDelayMs);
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
