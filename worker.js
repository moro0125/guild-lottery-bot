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
      if (id === "btn_draw_prizes") return res({ type: 4, data: { content: await drawPrizes(env.DB)
