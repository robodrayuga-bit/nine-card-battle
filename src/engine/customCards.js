// ============ カスタムカード: 効果ピッカーと公平ポイント ============
// 既存カードプール（コスト90未満）から導いた予算式:
//   ユニット/タンク/施設: ポイント = HP + ATK*2 + 射程 + タグ + 効果
//                          予算 = コスト + 4
//     例) ソルジャー 2c: 1+4=5 <= 6 / 幼龍 5c: 3+2+軽減4=9 <= 9
//         バリスタ 9c: 5+6+射程2=13 <= 13（既存の強カード並みが上限）
//   スペル: ポイント = 効果ポイント、予算 = コスト + 2
//     例) 乾電池 0c コスト+1: 2 <= 2 / 鉛蓄電池 3c コスト+5: 6 <= 5 は不可
//         （既存の突出した効率はカスタムでは再現できない）
//   魔法（再使用可）: ポイント = 効果ポイント*2、予算 = コスト + 6
// コスト90以上は封印カード。カスタムでも作れず、デッキにも入れられない。

export const SEALED_COST = 90;
export const isSealed = card => (card?.cost ?? 0) >= SEALED_COST;

const TAG_POINTS = {
  "先制": 2, "2回行動": 3, "速攻": 2, "タンク": 2,
  "反動": -1, "オーバークロック": 1, "施設": 0, "磁力": 0,
};
export const CUSTOM_TAGS = Object.keys(TAG_POINTS).filter(t => t !== "施設" && t !== "磁力");

// 効果ピッカーの選択肢。エンジンで実際に動く trigger/action/target の組み合わせだけ。
// amount: [最小, 最大]（null なら固定）。attrFilter: 属性選択が必要か。
export const EFFECT_OPTIONS = [
  { key: "none", label: "効果なし", types: ["unit", "tank", "facility", "spell", "magic"] },
  // ユニット/施設
  { key: "summon_draw", label: "召喚時：ドロー", types: ["unit", "tank", "facility"], amount: [1, 3],
    make: (a) => ({ effect: { trigger: "on_summon", target: "hand", action: "draw", amount: a }, targetType: "none" }),
    desc: a => `召喚時${a}枚ドロー`, points: a => a + 2 },
  { key: "summon_gain", label: "召喚時：コスト獲得", types: ["unit", "tank", "facility"], amount: [1, 3],
    make: (a) => ({ effect: { trigger: "on_summon", target: "self", action: "gain_cost", amount: a }, targetType: "none" }),
    desc: a => `召喚時コスト+${a}`, points: a => a + 2 },
  { key: "summon_damage", label: "召喚時：ランダムな敵にダメージ", types: ["unit", "tank"], amount: [1, 3],
    make: (a) => ({ effect: { trigger: "on_summon", target: "random_enemy", action: "damage", amount: a }, targetType: "none" }),
    desc: a => `召喚時ランダムな敵に${a}ダメージ`, points: a => a + 2 },
  { key: "death_damage", label: "破壊時：隣接全体にダメージ", types: ["unit", "tank", "facility"], amount: [1, 3],
    make: (a) => ({ effect: { trigger: "on_death", target: "adj_all", action: "damage", amount: a }, targetType: "none" }),
    desc: a => `破壊時隣接する全カードに${a}ダメージ`, points: a => a + 2 },
  { key: "attack_heal", label: "攻撃時：HP回復", types: ["unit", "tank"], amount: [1, 3],
    make: (a) => ({ effect: { trigger: "on_attack", target: "self", action: "heal", amount: a }, targetType: "none" }),
    desc: a => `攻撃時HP+${a}回復`, points: a => a + 1 },
  { key: "cost_minus", label: "場にいる間：指定属性の召喚コスト-1", types: ["unit", "tank", "facility"], attrFilter: true,
    make: (a, attr) => ({ effect: { trigger: "passive", action: "cost_minus_attr", filter: { attr }, amount: 1, maxStack: 3 }, targetType: "none" }),
    desc: (a, attrLabel) => `場にいる間${attrLabel}属性の召喚コスト-1（最大3体まで重なる）`, points: () => 4 },
  { key: "forge", label: "隣接ユニットのATK+1", types: ["facility"],
    make: () => ({ effect: { trigger: "passive", action: "forge_adj" }, targetType: "none" }),
    desc: () => "隣接するユニットのATK+1", points: () => 4 },
  { key: "magnet", label: "磁力（ランダム対象を自身へ）", types: ["unit", "tank", "facility"],
    make: () => ({ effect: { trigger: "passive", action: "magnet" }, targetType: "none" }),
    desc: () => "ランダム効果の対象を自身に向ける", points: () => 3 },
  { key: "turn_gain", label: "ターン開始時：コスト+1", types: ["facility"],
    make: () => ({ effect: { trigger: "turn_start", action: "gain_cost", amount: 1 }, targetType: "none" }),
    desc: () => "ターン開始時コスト+1", points: () => 5 },
  { key: "growth", label: "成長（手札の指定属性を召喚）", types: ["facility"], attrFilter: true,
    // 既存の成長施設は全て maxCost = コスト+3。同じ規則で自動決定する
    make: (a, attr, card) => ({ effect: { trigger: "activate", action: "growth", filter: { attr }, maxCost: (card?.cost || 0) + 3 }, targetType: "none" }),
    desc: (a, attrLabel, card) => `手札の${attrLabel}属性コスト${(card?.cost || 0) + 3}以下を召喚`,
    points: (a, attr, card) => (card?.cost || 0) + 2 },
  { key: "link_atk", label: "機械リンク時：ATK+1", types: ["unit", "tank", "facility"],
    make: () => ({ effect: { trigger: "link_machine", target: "self", action: "atk_up", amount: 1 }, targetType: "none" }),
    desc: () => "機械属リンク時ATK+1", points: () => 3 },
  { key: "link_gain", label: "機械リンク時：コスト+1", types: ["unit", "tank", "facility"],
    make: () => ({ effect: { trigger: "link_machine", target: "self", action: "gain_cost", amount: 1 }, targetType: "none" }),
    desc: () => "機械属リンク時コスト+1", points: () => 3 },
  { key: "link_damage", label: "機械リンク時：敵前列に1ダメージ", types: ["unit", "tank", "facility"],
    make: () => ({ effect: { trigger: "link_machine", target: "enemy_front_col", action: "damage", amount: 1 }, targetType: "none" }),
    desc: () => "機械属リンク時前列に1ダメージ", points: () => 3 },
  { key: "swap_self", label: "場の壁属性と位置を入れ替え", types: ["unit", "tank"],
    make: () => ({ effect: { trigger: "activate", target: "select_ally_wall", action: "swap_self" }, targetType: "ally_wall" }),
    desc: () => "場の壁属性と位置を入れ替え", points: () => 3 },
  // スペル / 魔法（魔法は再使用できるので gain/draw は選べない）
  { key: "spell_damage", label: "敵1体にダメージ", types: ["spell", "magic"], amount: [1, 5],
    make: (a) => ({ effect: { trigger: "activate", target: "select_enemy", action: "damage", amount: a }, targetType: "enemy" }),
    desc: a => `敵1体に${a}ダメージ`, points: a => a + 1 },
  { key: "spell_damage_random", label: "ランダムな敵にダメージ", types: ["spell", "magic"], amount: [1, 5],
    make: (a) => ({ effect: { trigger: "activate", target: "random_enemy", action: "damage", amount: a }, targetType: "none" }),
    desc: a => `ランダムな敵に${a}ダメージ`, points: a => a },
  { key: "spell_damage_front", label: "敵前列全体にダメージ", types: ["spell", "magic"], amount: [1, 3],
    make: (a) => ({ effect: { trigger: "activate", target: "all_enemy_front", action: "damage", amount: a }, targetType: "none" }),
    desc: a => `敵前列全体に${a}ダメージ`, points: a => a + 3 },
  { key: "spell_damage_core", label: "敵コアにダメージ", types: ["spell"], amount: [1, 2],
    make: (a) => ({ effect: { trigger: "activate", target: "enemy_core", action: "damage", amount: a }, targetType: "none" }),
    desc: a => `敵コアに${a}ダメージ`, points: a => a + 2 },
  { key: "spell_heal", label: "味方1体HP回復", types: ["spell", "magic"], amount: [1, 5],
    make: (a) => ({ effect: { trigger: "activate", target: "select_ally", action: "heal", amount: a }, targetType: "ally" }),
    desc: a => `味方1体HP+${a}回復`, points: a => a },
  { key: "spell_atk_temp", label: "味方1体ATKアップ（このターン）", types: ["spell", "magic"], amount: [1, 4],
    make: (a) => ({ effect: { trigger: "activate", target: "select_ally", action: "atk_up_temp", amount: a }, targetType: "ally" }),
    desc: a => `味方1体ATK+${a}（このターン）`, points: a => a + 1 },
  { key: "spell_gain", label: "コスト獲得", types: ["spell"], amount: [1, 5],
    make: (a) => ({ effect: { trigger: "activate", target: "self", action: "gain_cost", amount: a }, targetType: "none" }),
    desc: a => `${a}コスト獲得`, points: a => a + 1 },
  { key: "spell_draw", label: "ドロー", types: ["spell"], amount: [1, 4],
    make: (a) => ({ effect: { trigger: "activate", target: "self", action: "draw", amount: a }, targetType: "none" }),
    desc: a => `${a}枚ドロー`, points: a => a + 1 },
  { key: "spell_stun", label: "敵前列全体をスタン", types: ["spell", "magic"],
    make: () => ({ effect: { trigger: "activate", target: "all_enemy_front", action: "stun" }, targetType: "none" }),
    desc: () => "相手前列全体をスタン（行動不可）", points: () => 4 },
  { key: "spell_unrotate", label: "機械属1体を行動可能に", types: ["spell"],
    make: () => ({ effect: { trigger: "activate", target: "select_ally", action: "unrotate" }, targetType: "ally_machine" }),
    desc: () => "機械属1体を行動可能にする", points: () => 4 },
  { key: "spell_recycle", label: "墓地の指定属性をデッキに戻す", types: ["spell", "magic"], attrFilter: true,
    make: (a, attr) => ({ effect: { trigger: "activate", target: "grave", action: "recycle", filter: { attr } }, targetType: "none" }),
    desc: (a, attrLabel) => `墓地の${attrLabel}属性を全てデッキに戻す`, points: () => 5 },
];

export const effectOptionsFor = type => EFFECT_OPTIONS.filter(o => o.types.includes(type));
export const effectOption = key => EFFECT_OPTIONS.find(o => o.key === key) || EFFECT_OPTIONS[0];

// 既存カードの effect からピッカーの選択を逆引きする（編集時）
export function effectKeyOf(card) {
  const e = card?.effect;
  if (!e) return "none";
  const t = card.type;
  const match = (key) => EFFECT_OPTIONS.some(o => o.key === key && o.types.includes(t)) ? key : "none";
  if (e.action === "draw" && e.trigger === "on_summon") return match("summon_draw");
  if (e.action === "gain_cost" && e.trigger === "on_summon") return match("summon_gain");
  if (e.action === "damage" && e.trigger === "on_summon") return match("summon_damage");
  if (e.action === "damage" && e.trigger === "on_death") return match("death_damage");
  if (e.action === "heal" && e.trigger === "on_attack") return match("attack_heal");
  if (e.action === "cost_minus_attr") return match("cost_minus");
  if (e.action === "forge_adj") return match("forge");
  if (e.action === "magnet") return match("magnet");
  if (e.action === "gain_cost" && e.trigger === "turn_start") return match("turn_gain");
  if (e.action === "growth") return match("growth");
  if (e.trigger === "link_machine" && e.action === "atk_up") return match("link_atk");
  if (e.trigger === "link_machine" && e.action === "gain_cost") return match("link_gain");
  if (e.trigger === "link_machine" && e.action === "damage") return match("link_damage");
  if (e.action === "swap_self") return match("swap_self");
  if (e.action === "damage" && e.target === "select_enemy") return match("spell_damage");
  if (e.action === "damage" && e.target === "random_enemy") return match("spell_damage_random");
  if (e.action === "damage" && e.target === "all_enemy_front") return match("spell_damage_front");
  if (e.action === "damage" && e.target === "enemy_core") return match("spell_damage_core");
  if (e.action === "heal") return match("spell_heal");
  if (e.action === "atk_up_temp") return match("spell_atk_temp");
  if (e.action === "gain_cost") return match("spell_gain");
  if (e.action === "draw") return match("spell_draw");
  if (e.action === "stun") return match("spell_stun");
  if (e.action === "unrotate") return match("spell_unrotate");
  if (e.action === "recycle") return match("spell_recycle");
  return "none";
}

function rangePoints(card) {
  if (card.rangeType === "diamond") return Math.max(0, (card.dRange || 1) - 1) * 1.5;
  return Math.max(0, ((card.hRange || 1) - 1) / 2) + Math.max(0, (card.vRange || 1) - 1);
}

// 効果ポイント: ピッカーの選択肢に一致する形だけ数える。一致しない効果は Infinity（不正）
export function effectPoints(card) {
  const e = card?.effect;
  if (!e) return 0;
  const key = effectKeyOf(card);
  if (key === "none") return Infinity;
  const opt = effectOption(key);
  const amount = e.amount ?? 1;
  // 形の検証: make() で作り直して一致するか（amount/filter/maxCost の改竄を弾く）
  const attr = Array.isArray(e.filter?.attr) ? e.filter.attr[0] : e.filter?.attr;
  const rebuilt = opt.make(amount, attr, card);
  if (JSON.stringify(rebuilt.effect) !== JSON.stringify(e)) return Infinity;
  if ((card.targetType || "none") !== rebuilt.targetType) return Infinity;
  return opt.points(amount, attr, card);
}

export function cardPoints(card) {
  if (!card) return Infinity;
  const ep = effectPoints(card);
  if (!Number.isFinite(ep)) return Infinity;
  if (card.type === "spell") return ep;
  if (card.type === "magic") return ep * 2;
  const tags = (card.tags || []).reduce((a, t) => a + (TAG_POINTS[t] ?? Infinity), 0);
  return (card.hp || 0) + (card.atk || 0) * 2 + rangePoints(card) + tags + ep
    + (card.type === "tank" ? 1 : 0);
}

export function cardBudget(card) {
  if (card?.type === "spell") return (card.cost || 0) + 2;
  if (card?.type === "magic") return (card.cost || 0) + 6;
  return (card?.cost || 0) + 4;
}

const VALID_TYPES = ["unit", "tank", "facility", "spell", "magic"];
const VALID_ATTRS = ["none", "machine", "dragon", "wall", "earth", "grass", "bug", "crystal", "trump", "eu"];

// カスタムカードとして公平か。戻り値: { ok, points, budget, reason }
export function validateCustomCard(card) {
  const points = cardPoints(card);
  const budget = cardBudget(card);
  const bad = reason => ({ ok: false, points, budget, reason });
  if (!card || typeof card.name !== "string" || !card.name.trim() || card.name.length > 20)
    return bad("名前が不正です");
  if (!VALID_TYPES.includes(card.type)) return bad("種類が不正です");
  if (!VALID_ATTRS.includes(card.attr)) return bad("属性が不正です");
  if (!Number.isInteger(card.cost) || card.cost < 0 || card.cost >= SEALED_COST)
    return bad("コストは0〜89（90以上は封印）です");
  if (card.conditional) return bad("条件効果はカスタムでは使えません");
  if ((card.tags || []).some(t => !(t in TAG_POINTS))) return bad("使えないタグです");
  if (card.type === "spell" || card.type === "magic") {
    if ((card.hp || 0) !== 0 || (card.atk || 0) !== 0) return bad("スペル/魔法のHP・ATKは0です");
    if (!card.effect) return bad("スペル/魔法には効果が必要です");
  } else {
    if (!Number.isInteger(card.hp) || card.hp < 1 || card.hp > 30) return bad("HPは1〜30です");
    if (!Number.isInteger(card.atk) || card.atk < 0 || card.atk > 15) return bad("ATKは0〜15です");
    if (![1, 3, 5].includes(card.hRange || 1)) return bad("横射程が不正です");
    if ((card.vRange || 1) < 1 || (card.vRange || 1) > 5) return bad("縦射程が不正です");
    if ((card.dRange || 1) < 1 || (card.dRange || 1) > 5) return bad("距離射程が不正です");
  }
  if (!Number.isFinite(points)) return bad("使えない効果です");
  if (points > budget) return bad(`ポイント超過（${points} / 予算${budget}）`);
  return { ok: true, points, budget, reason: "" };
}

const sameCardDef = (a, b) => {
  const pick = c => JSON.stringify({
    name: c.name, cost: c.cost, hp: c.hp, atk: c.atk, type: c.type, attr: c.attr,
    hRange: c.hRange || 1, vRange: c.vRange || 1, rangeType: c.rangeType || "rect",
    dRange: c.dRange || 1, effect: c.effect || null, conditional: c.conditional || null,
    targetType: c.targetType || "none", tags: c.tags || [],
  });
  return pick(a) === pick(b);
};

// 対戦状態内の全カードを検証する。
// 公式カードと完全一致するものはそのまま可（封印90+は不可）。
// それ以外（カスタム・改竄）は公平ポイント予算内でのみ可。
export function validateBattleCards(state, officialPool) {
  const official = new Map((officialPool || []).map(c => [String(c.id), c]));
  const seen = [];
  const collect = list => (list || []).forEach(c => { if (c) seen.push(c); });
  collect(state?.playerDeck); collect(state?.aiDeck);
  collect(state?.playerHand); collect(state?.aiHand);
  collect(state?.playerGrave); collect(state?.aiGrave);
  ["blue", "red"].forEach(s => (state?.board?.[s] || []).forEach(col => collect(col)));
  for (const c of seen) {
    if (c.id === "core" || c.isCore) continue;
    // 場のユニットはHP等が変化しているので src（元の定義）で判定する。
    // src が無い場のユニットは定義を復元できないため、名前・コストだけでは信用しない
    const def = c.src || c;
    const off = official.get(String(def.id));
    if (off && sameCardDef(def, off)) {
      if (isSealed(off)) return { ok: false, reason: `封印カード「${off.name}」は使えません` };
      continue;
    }
    // 場のユニット（srcなし）は現在HPで判定が狂うため、カスタム扱いでは通さない
    if (!c.src && c.uid) return { ok: false, reason: `定義不明のカード「${c.name}」` };
    const v = validateCustomCard(def);
    if (!v.ok) return { ok: false, reason: `「${def.name}」: ${v.reason}` };
  }
  return { ok: true, reason: "" };
}
