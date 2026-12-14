const ADMINISTRATOR_PERMISSION = 8n;

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("OK", { status: 200 });
    const sig = request.headers.get("X-Signature-Ed25519");
    const ts = request.headers.get("X-Signature-Timestamp");
    const raw = await request.text();
    if (!sig || !ts || !env.DISCORD_PUBLIC_KEY) return new Response("Unauthorized", { status: 401 });
    if (!(await verifySig(env.DISCORD_PUBLIC_KEY, sig, ts, raw))) return new Response("Bad sig", { status: 401 });
    const inter = JSON.parse(raw);

    if (inter.type === 1) return res({ type: 1 });

    if (inter.type === 2 && inter.data?.name === "lottery_setup") {
      const prizeListText = await getPrizeListText(env.DB, 20);
      return res({
        type: 4,
        data: {
          content: [
            "🎉 **ギルドプレゼント抽選会**",
            "・参加：「抽選に参加」を押してください（1人1番号・重複なし）",
            "・管理者：「景品に数字を抽選」→「結果発表」",
            "・次回の準備：「抽選リセット」（管理者のみ）",
            "",
            "🎁 **景品一覧（1〜20＋シークレット）**",
            prizeListText,
          ].join("\n"),
          components: [{
            type: 1,
            components: [
              { type: 2, style: 1, label: "抽選に参加", custom_id: "btn_join" },
              { type: 2, style: 2, label: "景品に数字を抽選", custom_id: "btn_draw_prizes" },
              { type: 2, style: 3, label: "結果発表", custom_id: "btn_announce" },
              { type: 2, style: 4, label: "抽選リセット", custom_id: "btn_reset" },
            ],
          }],
        },
      });
    }

    if (inter.type === 3) {
      const id = inter.data?.custom_id;
      const u = inter.member?.user || inter.user;
      const uid = u?.id;
      const name = u?.global_name || u?.username || "参加者";
      if (id === "btn_join") return res({ type: 4, data: { content: await join(env.DB, uid, name, Number(env.MAX_PARTICIPANTS || 14)) } });
      if (id === "btn_draw_prizes") return res({ type: 4, data: { content: await drawPrizes(env.DB) } });
      if (id === "btn_announce") return res({ type: 4, data: { content: await announce(env.DB) } });
      if (id === "btn_reset") {
        if (!isAdmin(inter)) {
          return res({ type: 4, data: { content: "⚠️ 「抽選リセット」はサーバー管理者のみ実行できます。" } });
        }
        return res({ type: 4, data: { content: await resetLottery(env.DB) } });
      }
    }

    return new Response("Unhandled", { status: 400 });
  },
};

function isAdmin(inter) {
  const perms = inter.member?.permissions;
  if (!perms) return false;
  try {
    return (BigInt(perms) & ADMINISTRATOR_PERMISSION) === ADMINISTRATOR_PERMISSION;
  } catch {
    return false;
  }
}

function res(obj) {
  if (obj && obj.type === 4 && obj.data && !obj.data.flags) {
    obj.data.flags = 64;
  }
  return new Response(JSON.stringify(obj), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function getPrizeListText(db, limit = null) {
  const r = await db.prepare("SELECT id, prize_name FROM prizes ORDER BY id ASC").all();
  const prizes = r.results || [];
  if (!prizes.length) return "※ まだ景品が登録されていません。";
  if (!limit || prizes.length <= limit) {
    return prizes.map((p, idx) => `${idx + 1}. ${p.prize_name}`).join("\n");
  }
  const visible = prizes.slice(0, limit).map((p, idx) => `${idx + 1}. ${p.prize_name}`);
  const hiddenCount = prizes.length - limit;
  visible.push(`シークレット × ${hiddenCount}`);
  return visible.join("\n");
}

async function join(db, uid, name, max) {
  if (!uid) return "ユーザー情報を取得できませんでした。";
  const cur = await db.prepare("SELECT assigned_number FROM participants WHERE user_id = ?").bind(uid).first();
  if (cur) return `📌 **${name}** さんは受付済みです。番号：**【${cur.assigned_number}】**`;
  const rows = await db.prepare("SELECT assigned_number FROM participants").all();
  const used = new Set((rows.results || []).map((r) => Number(r.assigned_number)));
  if (used.size >= max) return `⚠️ 定員（最大 ${max} 名）に達しています。`;
  const pool = [];
  for (let n = 1; n <= max; n++) if (!used.has(n)) pool.push(n);
  const num = pool[Math.floor(Math.random() * pool.length)];
  await db.prepare("INSERT INTO participants (user_id, username, assigned_number) VALUES (?, ?, ?)").bind(uid, name, num).run();
  return `🎟️ **${name}** さんが参加しました！番号：**【${num}】**`;
}

async function drawPrizes(db) {
  const r = await db.prepare("SELECT id, prize_name FROM prizes WHERE id <= 25 ORDER BY id ASC").all();
  const prizes = r.results || [];
  if (!prizes.length) return "⚠️ 採番対象の景品がありません。";
  await db.prepare("UPDATE prizes SET winning_number = NULL WHERE id > 25").run();
  const nums = Array.from({ length: prizes.length }, (_, i) => i + 1);
  for (let i = nums.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [nums[i], nums[j]] = [nums[j], nums[i]];
  }
  for (let i = 0; i < prizes.length; i++) {
    await db.prepare("UPDATE prizes SET winning_number = ? WHERE id = ?").bind(nums[i], prizes[i].id).run();
  }
  return `🎲 1〜25の景品 **${prizes.length}件** に1〜${prizes.length}を割り当てました（26〜30は対象外）。「結果発表」を押してください。`;
}

async function announce(db) {
  const pr = await db.prepare("SELECT user_id, username, assigned_number FROM participants ORDER BY assigned_number ASC").all();
  const users = pr.results || [];
  const zr = await db.prepare("SELECT prize_name, winning_number FROM prizes WHERE winning_number IS NOT NULL ORDER BY winning_number ASC").all();
  const prizes = zr.results || [];
  if (!prizes.length) return "⚠️ 先に「景品に数字を抽選」を押してください。";
  if (!users.length) return "⚠️ 参加者がまだいません。";
  const map = new Map(prizes.map((p) => [Number(p.winning_number), p.prize_name]));
  const lines = ["🏆 **抽選結果発表** 🏆"];
  for (const u of users) {
    const n = Number(u.assigned_number);
    const prize = map.get(n);
    lines.push(prize ? `・番号 **【${n}】** ${u.username} → **${prize}** 🎉` : `・番号 **【${n}】** ${u.username} → 今回は景品なし（ハズレ）`);
  }
  const allPrizesText = await getPrizeListText(db);
  lines.push("", "📜 **全景品一覧（シークレット・ネタ枠含む）**", allPrizesText);
  return lines.join("\n");
}

async function resetLottery(db) {
  await db.prepare("DELETE FROM participants").run();
  await db.prepare("UPDATE prizes SET winning_number = NULL").run();
  const prizeListText = await getPrizeListText(db, 20);
  return [
    "🧹 **抽選データをリセットしました！**",
    "参加者リストを空にし、景品の割り当て番号をクリアしました。",
    "",
    "🎁 **景品一覧（1〜20＋シークレット）**",
    prizeListText,
  ].join("\n");
}

async function verifySig(pubHex, sigHex, ts, body) {
  try {
    const pub = hexToBytes(pubHex);
    const sig = hexToBytes(sigHex);
    const msg = new TextEncoder().encode(ts + body);
    const key = await crypto.subtle.importKey("raw", pub, { name: "Ed25519", namedCurve: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, sig, msg);
  } catch {
    return false;
  }
}

function hexToBytes(hex) {
  const c = hex.trim();
  const out = new Uint8Array(c.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(c.substr(i * 2, 2), 16);
  return out;
}
