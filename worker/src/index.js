const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const FOOD_SPACES = [500, 1000, 2000, 4000, 6000, 8000];
const FOOD_PRICES = [2000, 4000, 6000, 8000, 10000];
const FOOD_MAX_LEVEL = 5;

const PRODUCTION_SPEEDS = [2, 3, 4, 6, 8, 12];
const PRODUCTION_PRICES = [2500, 5000, 10000, 20000, 40000];
const PRODUCTION_MAX_LEVEL = 5;

const TAP_SIZES = [1, 2, 3, 4, 6, 8];
const DRAIN_PRICES = [2000, 4000, 8000, 16000, 32000];
const DRAIN_MAX_LEVEL = 5;

const HERO1_PRICES = [15, 40, 80];
const HERO1_POWER = [2, 5, 10];
const HERO2_PRICES = [5, 15, 35];
const HERO2_POWER = [1, 2, 4];

const REFERRAL_GEMS = 5;
const REFERRAL_MILESTONES = { 3: 5, 5: 5, 10: 10, 25: 45 };

const VILLAIN_PRICES = {
  villain_1: 30000,
  villain_2: 15000,
  villain_3: 10000,
  villain_4: 5000,
};
const VILLAIN_IDS = ["villain_1", "villain_2", "villain_3", "villain_4"];

function json(data, status = 200) {
  return Response.json(data, { status, headers: cors });
}

function getMaxFood(level) {
  return FOOD_SPACES[Math.min(level, FOOD_MAX_LEVEL)];
}

function getFoodRegen(level) {
  return PRODUCTION_SPEEDS[Math.min(level, PRODUCTION_MAX_LEVEL)];
}

function getTapSize(level) {
  return TAP_SIZES[Math.min(level || 0, DRAIN_MAX_LEVEL)];
}

function getHeroPower(level, powerArray) {
  if (level >= 1 && level <= 3) return powerArray[level - 1];
  return 0;
}

async function verifyInitData(initData, botToken) {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const encoder = new TextEncoder();
  const secretKey = await crypto.subtle.importKey("raw", encoder.encode("WebAppData"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const secret = await crypto.subtle.sign("HMAC", secretKey, encoder.encode(botToken));
  const hmacKey = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(dataCheckString));
  const computed = [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (computed !== hash) return null;
  const userJson = params.get("user");
  return userJson ? JSON.parse(userJson) : null;
}

async function getUserFromToken(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.replace("Bearer ", "");
  if (!token) return null;
  const row = await env.DB.prepare("SELECT user_id FROM sessions WHERE token = ? AND expires_at > ?").bind(token, Date.now()).first();
  return row ? row.user_id : null;
}

function calcFood(currentFood, lastRegen, maxFood, foodRegen) {
  const now = Math.floor(Date.now() / 1000);
  const elapsed = now - lastRegen;
  const regen = Math.floor(elapsed * foodRegen);
  const newFood = Math.min(currentFood + regen, maxFood);
  return { food: newFood, lastRegen: now };
}

function getTotalPower(hero1_level, hero2_level) {
  let power = 0;
  if (hero1_level > 0) power += HERO1_POWER[hero1_level - 1];
  if (hero2_level > 0) power += HERO2_POWER[hero2_level - 1];
  return power;
}

function heroPowerSql() {
  const hero1 = HERO1_POWER.map((power, i) => `WHEN ${i + 1} THEN ${power}`).join(" ");
  const hero2 = HERO2_POWER.map((power, i) => `WHEN ${i + 1} THEN ${power}`).join(" ");
  return `(CASE hero1_level ${hero1} ELSE 0 END + CASE hero2_level ${hero2} ELSE 0 END)`;
}

async function accrueHero(env, userId) {
  const updated = await env.DB.prepare(
    `UPDATE users SET
       score = score + MAX(0, unixepoch() - COALESCE(last_hero, unixepoch())) * ${heroPowerSql()},
       last_hero = unixepoch()
     WHERE id = ?
     RETURNING score, hero1_level, hero2_level`
  ).bind(userId).all();
  return updated.results?.[0] || null;
}

let drainColumnReady = null;
function ensureDrainColumn(env) {
  if (!drainColumnReady) {
    drainColumnReady = (async () => {
      const info = await env.DB.prepare("PRAGMA table_info(users)").all();
      const names = new Set((info.results || []).map((col) => col.name));
      if (!names.has("drain_level")) {
        await env.DB.prepare("ALTER TABLE users ADD COLUMN drain_level INTEGER NOT NULL DEFAULT 0").run();
      }
      if (!names.has("last_hero")) {
        await env.DB.prepare("ALTER TABLE users ADD COLUMN last_hero INTEGER").run();
        await env.DB.prepare("UPDATE users SET last_hero = unixepoch() WHERE last_hero IS NULL").run();
      }
    })();
  }
  return drainColumnReady;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    await ensureDrainColumn(env);

    if (url.pathname === "/api/auth" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const user = await verifyInitData(body.initData || "", env.BOT_TOKEN);
      if (!user) return json({ error: "invalid init data" }, 401);

      await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()).run();
      const existing = await env.DB.prepare("SELECT token FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY expires_at DESC LIMIT 1").bind(user.id, Date.now()).first();

      if (existing) {
        await env.DB.prepare("UPDATE users SET username = ? WHERE id = ?").bind(user.username || "", user.id).run();
        return json({ token: existing.token, user: { id: user.id, first_name: user.first_name } });
      }

      const token = crypto.randomUUID();
      const expiresAt = Date.now() + 1000 * 60 * 60 * 72;

      await env.DB.batch([
        env.DB.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").bind(token, user.id, expiresAt),
        env.DB.prepare("INSERT INTO users (id, username) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET username = ?").bind(user.id, user.username || "", user.username || ""),
      ]);

      return json({ token, user: { id: user.id, first_name: user.first_name } });
    }

    if (url.pathname === "/api/leaderboard") {
      const totalRow = await env.DB.prepare("SELECT COUNT(*) AS total FROM users").first();

      const rows = await env.DB.prepare(
        `SELECT u.id, u.username, COALESCE(SUM(d.amount), 0) AS donated
         FROM users u
         LEFT JOIN villain_donations d ON d.user_id = u.id
         GROUP BY u.id
         ORDER BY donated DESC
         LIMIT 10`
      ).all();

      return json({ total_users: totalRow.total, top: rows.results });
    }

    if (url.pathname === "/api/villains") {
      const rows = await env.DB.prepare(
        "SELECT villain_id, SUM(amount) AS total FROM villain_donations GROUP BY villain_id ORDER BY total DESC"
      ).all();
      return json({ villains: rows.results });
    }

    const userId = await getUserFromToken(request, env);
    if (!userId) return json({ error: "unauthorized" }, 401);

    if (url.pathname === "/api/me") {
      const accrued = await accrueHero(env, userId);
      const row = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first();
      if (!row) return json({ id: userId, score: 0, food: 500, max_food: 500, gems: 0, hero_power: 0, food_regen: 2, tap_size: 1 });
      if (accrued) row.score = accrued.score;

      const maxFood = getMaxFood(row.food_capacity_level);
      const foodRegen = getFoodRegen(row.production_level || 0);
      const { food } = calcFood(row.food, row.last_regen, maxFood, foodRegen);
      const heroPower = getTotalPower(row.hero1_level, row.hero2_level);

      return json({ ...row, food, max_food: maxFood, hero_power: heroPower, food_regen: foodRegen, tap_size: getTapSize(row.drain_level) });
    }

    if (url.pathname === "/api/tap" && request.method === "POST") {
      await accrueHero(env, userId);
      const body = await request.json().catch(() => ({}));
      const count = Math.min(Math.max(Number(body.count) || 1, 1), 1000);
      const row = await env.DB.prepare("SELECT food, last_regen, food_capacity_level, production_level FROM users WHERE id = ?").bind(userId).first();
      const maxFood = getMaxFood(row.food_capacity_level);
      const foodRegen = getFoodRegen(row.production_level || 0);
      const now = Math.floor(Date.now() / 1000);
      const { food } = calcFood(row.food, row.last_regen, maxFood, foodRegen);
      const actualCount = Math.min(count, food);
      if (actualCount <= 0) return json({ error: "no food", food: 0, max_food: maxFood });

      await env.DB.prepare("UPDATE users SET score = score + ?, food = ?, last_regen = ? WHERE id = ?").bind(actualCount, food - actualCount, now, userId).run();
      const updated = await env.DB.prepare("SELECT score, food FROM users WHERE id = ?").bind(userId).first();
      return json({ id: userId, score: updated.score, food: updated.food, max_food: maxFood });
    }

    if (url.pathname === "/api/hero-tick" && request.method === "POST") {
      const accrued = await accrueHero(env, userId);
      if (!accrued) return json({ ok: false, power: 0, score: 0 });
      const power = getTotalPower(accrued.hero1_level, accrued.hero2_level);
      return json({ ok: power > 0, score: accrued.score, power });
    }

    if (url.pathname === "/api/shop") {
      const row = await env.DB.prepare("SELECT food_capacity_level, production_level, drain_level, hero1_level, hero2_level, gems FROM users WHERE id = ?").bind(userId).first();
      const level = row.food_capacity_level;
      const prodLevel = row.production_level || 0;
      const drainLevel = row.drain_level || 0;
      const isMax = level >= FOOD_MAX_LEVEL;
      const prodIsMax = prodLevel >= PRODUCTION_MAX_LEVEL;
      const drainIsMax = drainLevel >= DRAIN_MAX_LEVEL;

      const donRows = await env.DB.prepare("SELECT villain_id, amount, unlocked FROM villain_donations WHERE user_id = ?").bind(userId).all();
      const donMap = {};
      donRows.results.forEach(r => { donMap[r.villain_id] = r; });

      const villains = VILLAIN_IDS.map(id => ({
        id,
        amount: donMap[id]?.amount || 0,
        unlocked: donMap[id]?.unlocked || 0,
        price: VILLAIN_PRICES[id],
      }));

      return json({
        upgrades: [
          {
            id: "food_capacity", level,
            price: isMax ? 0 : FOOD_PRICES[level],
            current: getMaxFood(level),
            next: isMax ? getMaxFood(level) : getMaxFood(level + 1),
            max_level: FOOD_MAX_LEVEL,
          },
          {
            id: "production", level: prodLevel,
            price: prodIsMax ? 0 : PRODUCTION_PRICES[prodLevel],
            current: getFoodRegen(prodLevel),
            next: prodIsMax ? getFoodRegen(prodLevel) : getFoodRegen(prodLevel + 1),
            max_level: PRODUCTION_MAX_LEVEL,
          },
          {
            id: "drain", level: drainLevel,
            price: drainIsMax ? 0 : DRAIN_PRICES[drainLevel],
            current: getTapSize(drainLevel),
            next: drainIsMax ? getTapSize(drainLevel) : getTapSize(drainLevel + 1),
            max_level: DRAIN_MAX_LEVEL,
          },
        ],
        heroes: [
          { 
            id: 1, 
            level: row.hero1_level, 
            price: row.hero1_level >= 3 ? 0 : HERO1_PRICES[row.hero1_level], 
            power: getHeroPower(row.hero1_level, HERO1_POWER), 
            max_level: 3 
          },
          { 
            id: 2, 
            level: row.hero2_level, 
            price: row.hero2_level >= 3 ? 0 : HERO2_PRICES[row.hero2_level], 
            power: getHeroPower(row.hero2_level, HERO2_POWER), 
            max_level: 3 
          },
        ],
        villains,
        gems: row.gems,
      });
    }

    if (url.pathname === "/api/buy" && request.method === "POST") {
      await accrueHero(env, userId);
      const body = await request.json().catch(() => ({}));
      const type = body.type;
      const id = body.id;

      if (type === "food_capacity") {
        const row = await env.DB.prepare("SELECT score, food_capacity_level FROM users WHERE id = ?").bind(userId).first();
        if (row.food_capacity_level >= FOOD_MAX_LEVEL) return json({ error: "max level" }, 400);
        const price = FOOD_PRICES[row.food_capacity_level];
        if (row.score < price) return json({ error: "not enough score" }, 400);
        await env.DB.prepare("UPDATE users SET score = score - ?, food_capacity_level = food_capacity_level + 1 WHERE id = ?").bind(price, userId).run();
        const updated = await env.DB.prepare("SELECT score, food_capacity_level FROM users WHERE id = ?").bind(userId).first();
        return json({ ok: true, score: updated.score, max_food: getMaxFood(updated.food_capacity_level) });
      }

      if (type === "production") {
        const row = await env.DB.prepare("SELECT score, production_level FROM users WHERE id = ?").bind(userId).first();
        if ((row.production_level || 0) >= PRODUCTION_MAX_LEVEL) return json({ error: "max level" }, 400);
        const price = PRODUCTION_PRICES[row.production_level || 0];
        if (row.score < price) return json({ error: "not enough score" }, 400);
        await env.DB.prepare("UPDATE users SET score = score - ?, production_level = production_level + 1 WHERE id = ?").bind(price, userId).run();
        const updated = await env.DB.prepare("SELECT score, production_level FROM users WHERE id = ?").bind(userId).first();
        return json({ ok: true, score: updated.score, food_regen: getFoodRegen(updated.production_level) });
      }

      if (type === "drain") {
        const row = await env.DB.prepare("SELECT score, drain_level FROM users WHERE id = ?").bind(userId).first();
        const level = row.drain_level || 0;
        if (level >= DRAIN_MAX_LEVEL) return json({ error: "max level" }, 400);
        const price = DRAIN_PRICES[level];
        if (row.score < price) return json({ error: "not enough score" }, 400);
        await env.DB.prepare("UPDATE users SET score = score - ?, drain_level = drain_level + 1 WHERE id = ?").bind(price, userId).run();
        const updated = await env.DB.prepare("SELECT score, drain_level FROM users WHERE id = ?").bind(userId).first();
        return json({ ok: true, score: updated.score, tap_size: getTapSize(updated.drain_level) });
      }

      if (type === "hero") {
        const row = await env.DB.prepare("SELECT gems, hero1_level, hero2_level FROM users WHERE id = ?").bind(userId).first();
        const level = id === 1 ? row.hero1_level : row.hero2_level;
        if (level >= 3) return json({ error: "max level" }, 400);
        const price = id === 1 ? HERO1_PRICES[level] : HERO2_PRICES[level];
        if (row.gems < price) return json({ error: "not enough gems" }, 400);
        const col = id === 1 ? "hero1_level" : "hero2_level";
        await env.DB.prepare(`UPDATE users SET gems = gems - ?, ${col} = ${col} + 1 WHERE id = ?`).bind(price, userId).run();
        const updated = await env.DB.prepare("SELECT gems, hero1_level, hero2_level FROM users WHERE id = ?").bind(userId).first();
        const newPower = getTotalPower(updated.hero1_level, updated.hero2_level);
        return json({ ok: true, gems: updated.gems, hero1_level: updated.hero1_level, hero2_level: updated.hero2_level, hero_power: newPower });
      }

      if (type === "villain_unlock") {
        const price = VILLAIN_PRICES[id];
        if (!price) return json({ error: "invalid villain" }, 400);

        const row = await env.DB.prepare("SELECT score FROM users WHERE id = ?").bind(userId).first();
        if (row.score < price) return json({ error: "not enough score" }, 400);

        await env.DB.prepare("UPDATE users SET score = score - ? WHERE id = ?").bind(price, userId).run();
        await env.DB.prepare(
          "INSERT INTO villain_donations (user_id, villain_id, unlocked) VALUES (?, ?, 1) ON CONFLICT(user_id, villain_id) DO UPDATE SET unlocked = 1"
        ).bind(userId, id).run();

        const updated = await env.DB.prepare("SELECT score FROM users WHERE id = ?").bind(userId).first();
        return json({ ok: true, score: updated.score });
      }

      return json({ error: "invalid buy" }, 400);
    }

    if (url.pathname === "/api/donate" && request.method === "POST") {
      await accrueHero(env, userId);
      const body = await request.json().catch(() => ({}));
      const villainId = body.villain_id;
      const amount = Math.min(Math.max(Number(body.amount) || 0, 1), 100000);
      if (!VILLAIN_IDS.includes(villainId)) return json({ error: "invalid villain" }, 400);

      const row = await env.DB.prepare("SELECT score FROM users WHERE id = ?").bind(userId).first();
      if (row.score < amount) return json({ error: "not enough score" }, 400);

      const don = await env.DB.prepare("SELECT unlocked FROM villain_donations WHERE user_id = ? AND villain_id = ?").bind(userId, villainId).first();
      if (!don || !don.unlocked) return json({ error: "not unlocked" }, 400);

      await env.DB.batch([
        env.DB.prepare("UPDATE users SET score = score - ? WHERE id = ?").bind(amount, userId),
        env.DB.prepare("UPDATE villain_donations SET amount = amount + ? WHERE user_id = ? AND villain_id = ?").bind(amount, userId, villainId),
      ]);

      const updated = await env.DB.prepare("SELECT score FROM users WHERE id = ?").bind(userId).first();
      return json({ ok: true, score: updated.score });
    }

    if (url.pathname === "/api/referral" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const referrerId = Number(body.referrer_id);
      if (!referrerId || referrerId === userId) return json({ error: "invalid referrer" }, 400);

      const existing = await env.DB.prepare("SELECT referred_by FROM users WHERE id = ?").bind(userId).first();
      if (existing.referred_by) return json({ error: "already referred" }, 400);

      const referrer = await env.DB.prepare("SELECT id, referral_count FROM users WHERE id = ?").bind(referrerId).first();
      if (!referrer) return json({ error: "referrer not found" }, 404);

      const newCount = (referrer.referral_count || 0) + 1;
      const bonus = REFERRAL_MILESTONES[newCount] || 0;
      const totalGems = REFERRAL_GEMS + bonus;

      await env.DB.batch([
        env.DB.prepare("INSERT INTO referrals (referrer_id, referred_id, gems_awarded) VALUES (?, ?, ?)").bind(referrerId, userId, totalGems),
        env.DB.prepare("UPDATE users SET gems = gems + ?, referral_count = referral_count + 1 WHERE id = ?").bind(totalGems, referrerId),
        env.DB.prepare("UPDATE users SET referred_by = ? WHERE id = ?").bind(referrerId, userId),
      ]);

      return json({ ok: true, gems_awarded: totalGems });
    }

    if (url.pathname === "/api/referrals") {
      const row = await env.DB.prepare("SELECT gems, referral_count, referred_by FROM users WHERE id = ?").bind(userId).first();
      const list = await env.DB.prepare(
        "SELECT r.referred_id, u.username FROM referrals r LEFT JOIN users u ON u.id = r.referred_id WHERE r.referrer_id = ? ORDER BY r.created_at DESC LIMIT 50"
      ).bind(userId).all();
      return json({ gems: row.gems, referral_count: row.referral_count, referred_by: row.referred_by, list: list.results });
    }

    return json({ error: "not found" }, 404);
  },
};