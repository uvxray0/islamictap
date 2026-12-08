const FOOD_REGEN_INTERVAL = 1000;

let foodRegen = 2;
let tg = null;
let initData = "";

let tapCount = 0;
let tapResetTimer = null;
const MAX_TAPS_PER_SECOND = 10;

const recentTaps = [];
const TAP_HISTORY_SIZE = 20;

let autoClickerWarnings = 0;
let autoClickerCooldown = 0;

function startThrottle() {
  if (window.state.throttleTimer) return;
  window.state.throttleTimer = setInterval(flushTaps, 5000);
}

function stopThrottle() {
  if (window.state.throttleTimer) {
    clearInterval(window.state.throttleTimer);
    window.state.throttleTimer = null;
  }
}

function scheduleDebounce() {
  if (window.state.debounceTimer) clearTimeout(window.state.debounceTimer);
  window.state.debounceTimer = setTimeout(() => {
    flushTaps();
    stopThrottle();
  }, 5000);
}

async function flushTaps() {
  if (window.state.sending || window.state.pendingTaps === 0 || !window.state.token) return;
  window.state.sending = true;
  const count = window.state.pendingTaps;
  window.state.pendingTaps = 0;

  try {
    const res = await fetch(`${API_URL}/api/tap`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${window.state.token}` },
      body: JSON.stringify({ count }),
    });
    if (!res.ok) throw new Error("tap failed");
  } catch (e) {
    window.state.pendingTaps += count;
    window.state.score -= count;
    window.state.food += count;
    document.getElementById("score").textContent = window.state.score;
    updateFoodUI();
  } finally {
    window.state.sending = false;
  }
}

let lastHeroUiAt = 0;

function noteHeroUi() {
  lastHeroUiAt = Date.now();
}

function catchUpHeroUi() {
  if (window.state.heroPower <= 0 || !lastHeroUiAt) return;
  const elapsed = Math.floor((Date.now() - lastHeroUiAt) / 1000);
  if (elapsed <= 0) return;
  lastHeroUiAt += elapsed * 1000;
  window.state.score += elapsed * window.state.heroPower;
  const el = document.getElementById("score");
  if (el) el.textContent = window.state.score;
}

function startHeroTick() {
  if (window.state.heroTickTimer) return;
  if (!lastHeroUiAt) noteHeroUi();
  window.state.heroTickTimer = setInterval(() => {
    if (document.visibilityState === "hidden") return;
    catchUpHeroUi();
  }, 1000);
}

async function syncHero(keepalive = false) {
  if (!window.state.token || window.state.heroPower <= 0) return;
  if (!keepalive) await flushTaps();
  try {
    const data = await apiHeroTick(keepalive);
    if (keepalive || !data || data.score === undefined) return;
    window.state.score = data.score + (window.state.pendingTaps || 0);
    const el = document.getElementById("score");
    if (el) el.textContent = window.state.score;
    noteHeroUi();
  } catch (e) {}
}

function onHeroWake() {
  catchUpHeroUi();
  syncHero(false);
}

function onHeroSleep() {
  flushTaps();
  stopThrottle();
  syncHero(true);
}

function regenFood() {
  if (window.state.food < window.state.maxFood) {
    window.state.food = Math.min(window.state.food + foodRegen, window.state.maxFood);
    updateFoodUI();
  }
}

function isAutoClicker(taps) {
  if (taps.length < 5) return false;

  const totalTime = taps[taps.length - 1].t - taps[0].t;
  const avgInterval = totalTime / (taps.length - 1);

  if (avgInterval < 100) return true;

  return false;
}

function canTap(x, y) {
  if (autoClickerCooldown > 0) {
    autoClickerCooldown--;
    return false;
  }

  const now = Date.now();
  recentTaps.push({ x, y, t: now });
  if (recentTaps.length > TAP_HISTORY_SIZE) recentTaps.shift();

  if (recentTaps.length >= 5 && isAutoClicker(recentTaps)) {
    showAutoClickerWarning();
    autoClickerCooldown = 20;
    recentTaps.length = 0;
    return false;
  }

  if (tapCount >= MAX_TAPS_PER_SECOND) return false;

  tapCount++;
  if (!tapResetTimer) {
    tapResetTimer = setTimeout(() => {
      tapCount = 0;
      tapResetTimer = null;
    }, 1000);
  }

  return true;
}

function showAutoClickerWarning() {
  autoClickerWarnings++;

  const warnings = {
    fa: [
      "🎯 دوست عزیز، auto clicker رو خاموش کن!",
      "😔 می‌دونم ازش متنفری، ولی چرا گوش نمی‌دی؟",
      "😠 خاموشش کن دیگه!",
    ],
    en: [
      "🎯 Hey friend, turn off the auto clicker!",
      "😔 I know you hate it, but why won't you listen?",
      "😠 Turn it off already!",
    ],
  };

  const lang = getLang();
  const messages = warnings[lang];
  const index = (autoClickerWarnings - 1) % messages.length;
  const message = messages[index];

  const overlay = document.getElementById("autoclicker-overlay");
  const textEl = document.getElementById("autoclicker-text");

  if (!overlay || !textEl) {
    console.error("AutoClicker modal elements not found");
    return;
  }

  textEl.textContent = message;
  overlay.classList.add("show");
}

async function loadState() {
  const data = await apiMe();
  window.state.score = data.score;
  window.state.food = data.food;
  window.state.maxFood = data.max_food;
  window.state.gems = data.gems;
  window.state.heroPower = data.hero_power || 0;
  window.state.tapSize = data.tap_size || 1;
  foodRegen = data.food_regen || 2;

  document.getElementById("score").textContent = window.state.score;
  updateFoodUI();
  updateGemsUI();
  updateSpeedUI();
  noteHeroUi();

  if (window.state.heroPower > 0) startHeroTick();
}

async function loadLeaderboard() {
  const data = await apiLeaderboard();
  window.state.leaderboardData = data;
  renderLeaderboard(window.state.leaderboardData);
}

async function init() {
  tg = window.Telegram?.WebApp;
  initData = tg?.initData || "";

  if (!initData) {
    document.body.innerHTML = "<p style='padding:40px;text-align:center;color:#fff'>Please open this app inside Telegram.</p>";
    return;
  }

  tg.ready();
  tg.expand();

  const tipsOverlay = document.getElementById("tips-overlay");
  if (!localStorage.getItem("tips_seen")) tipsOverlay.classList.add("show");
  document.getElementById("tips-ok").addEventListener("click", () => {
    localStorage.setItem("tips_seen", "1");
    tipsOverlay.classList.remove("show");
  });

  const autoclickerOk = document.getElementById("autoclicker-ok");
  if (autoclickerOk) {
    autoclickerOk.addEventListener("click", () => {
      document.getElementById("autoclicker-overlay").classList.remove("show");
    });
  }

  document.getElementById("lang-switch").addEventListener("click", () => {
    setLang(getLang() === "fa" ? "en" : "fa");
  });

  setLang(getLang());

  const userId = tg.initDataUnsafe.user.id;
  const refLinkEl = document.getElementById("ref-link");
  refLinkEl.value = `https://t.me/islamictapbot/invite?startapp=ref_${userId}`;

  document.getElementById("ref-copy").addEventListener("click", () => {
    refLinkEl.select();
    document.execCommand("copy");
    showToast(translations[getLang()].copied, "success");
  });

  document.getElementById("donate-cancel").addEventListener("click", closeDonateModal);
  document.getElementById("donate-confirm").addEventListener("click", confirmDonate);

  const displayName = tg.initDataUnsafe.user.first_name || "Player";
  document.getElementById("user-name").textContent = displayName;
  document.getElementById("user-avatar").textContent = displayName[0].toUpperCase();

  const coinEl = document.getElementById("coin");
  coinEl.addEventListener("click", (e) => {
    if (!canTap(e.clientX, e.clientY)) return;
    const tapSize = window.state.tapSize || 1;
    if (window.state.food < tapSize) return;
    window.state.food -= tapSize;
    window.state.score += tapSize;
    document.getElementById("score").textContent = window.state.score;
    window.state.pendingTaps += tapSize;
    updateFoodUI();
    spawnFloat(e.clientX, e.clientY, tapSize);
    if (navigator.vibrate) navigator.vibrate(8);
    startThrottle();
    scheduleDebounce();
  });

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");

      const target = tab.getAttribute("data-tab");
      document.getElementById("stats-panel").classList.remove("show");
      document.getElementById("shop-panel").classList.remove("show");
      document.getElementById("referral-panel").classList.remove("show");

      if (target === "stats") {
        document.getElementById("stats-panel").classList.add("show");
        renderLeaderboard(window.state.leaderboardData || { total_users: 0, top: [] });
      } else if (target === "shop") {
        document.getElementById("shop-panel").classList.add("show");
        loadShop();
      } else if (target === "referral") {
        document.getElementById("referral-panel").classList.add("show");
        loadReferrals();
      }
    });
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") onHeroSleep();
    else onHeroWake();
  });
  window.addEventListener("pagehide", onHeroSleep);
  window.addEventListener("pageshow", onHeroWake);
  if (tg.onEvent) {
    tg.onEvent("deactivated", onHeroSleep);
    tg.onEvent("activated", onHeroWake);
  }

  setInterval(regenFood, FOOD_REGEN_INTERVAL);

  try {
    const data = await apiAuth(initData);
    window.state.token = data.token;
    await loadState();
  } catch (e) {
    document.getElementById("score").textContent = "?";
    return;
  }

  try { await processReferral(); } catch (e) {}
  try { await loadLeaderboard(); } catch (e) {}
}

document.addEventListener("DOMContentLoaded", init);