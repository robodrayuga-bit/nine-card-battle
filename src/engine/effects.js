import { ATTRS } from '../constants/index.js';

export { applyConditionals } from './conditionals.js';

const attrList = f => (Array.isArray(f?.attr) ? f.attr : [f?.attr]);
const isPassive = e => !e?.trigger || e.trigger === "passive";

// 対象は座標に加えて uid を持たせ、破壊で列が詰まっても同じユニットを指せるようにする
const targetOf = (board, side, col, idx) => {
  const u = board[side]?.[col]?.[idx];
  return u ? { side, col, idx, uid: u.uid } : null;
};

// ===== ターゲット解決 =====
export function resolveTargets(target, ctx) {
  const { board, side, col, idx, hand } = ctx;
  const enem = side === "blue" ? "red" : "blue";
  const magnets = board[enem].flat().filter(u => u?.effect?.action === "magnet" && isPassive(u.effect));

  const allEnemyUnits = () => {
    const list = [];
    board[enem].forEach((c, ci) => c.forEach((u, ii) => {
      if (u) list.push(targetOf(board, enem, ci, ii));
    }));
    return list;
  };
  // 磁力持ちがいればランダム対象はそちらへ
  const pickRandom = list => {
    if (list.length === 0) return null;
    if (magnets.length > 0) {
      const m = list.filter(t => magnets.some(mg => mg.uid === t.uid));
      if (m.length > 0) return m[Math.floor(Math.random() * m.length)];
    }
    return list[Math.floor(Math.random() * list.length)];
  };
  const adjacent = [[col - 1, idx], [col + 1, idx], [col, idx - 1], [col, idx + 1]]
    .filter(([c, i]) => c >= 0 && c < 3 && i >= 0 && i < 3);

  switch (target) {
    case "self":
      return [targetOf(board, side, col, idx)].filter(Boolean);
    case "random_enemy":
      return [pickRandom(allEnemyUnits())].filter(Boolean);
    case "all_enemy_front":
      return board[enem].map((c, ci) => targetOf(board, enem, ci, 0)).filter(Boolean);
    case "enemy_core":
      return board[enem].flatMap((c, ci) => c.map((u, ii) => (u?.isCore ? targetOf(board, enem, ci, ii) : null))).filter(Boolean);
    case "adj_all": {
      // 自陣内の上下左右 + 前列同士が向かい合う敵前列のみ（敵陣の同じ座標は隣接ではない）
      const out = adjacent.map(([c, i]) => targetOf(board, side, c, i)).filter(Boolean);
      if (idx === 0) {
        const t = targetOf(board, enem, col, 0);
        if (t) out.push(t);
      }
      return out;
    }
    case "adj_wall":
      return adjacent
        .filter(([c, i]) => board[side]?.[c]?.[i]?.attr === ATTRS.WALL)
        .map(([c, i]) => targetOf(board, side, c, i))
        .filter(Boolean);
    case "enemy_front_col":
      return [targetOf(board, enem, col, 0)].filter(Boolean);
    case "hand":
      return hand ? [{ hand: true }] : [];
    case "grave":
      return [{ grave: true }];
    default:
      return [];
  }
}

// ===== ユニット → 墓地・山札に置くカードの形へ =====
export function unitToCard(u) {
  if (u.src) return { ...u.src };
  return {
    id: u.cardId, name: u.name, cost: u.originalCost ?? u.cost,
    hp: u.maxHp, atk: u.baseAtk ?? u.atk,
    hRange: u.hRange, vRange: u.baseVRange ?? u.vRange,
    rangeType: u.rangeType, dRange: u.dRange,
    type: u.type, attr: u.attr, effect: u.effect, conditional: u.conditional,
    tags: u.baseTags || u.tags || [], desc: u.desc,
    image: u.image, skin: u.skin, _k: u._k,
  };
}

// ===== アクション実行 =====
export function applyAction(effect, targets, ctx, state) {
  if (!effect?.action) return state;
  const { side, col, idx, log } = ctx;
  let s = { ...state };
  const enem = side === "blue" ? "red" : "blue";
  const say = msg => { if (log) log.push(msg); };
  targets = targets || [];

  // 対象ユニットを uid（なければ座標）で引き直す。破壊で列が詰まってもずれない
  const findUnit = t => {
    if (!t || t.hand || t.grave) return null;
    if (t.uid) {
      for (const sd of ["blue", "red"])
        for (let ci = 0; ci < 3; ci++) {
          const ii = s.board[sd][ci].findIndex(u => u?.uid === t.uid);
          if (ii >= 0) return { side: sd, col: ci, idx: ii, unit: s.board[sd][ci][ii] };
        }
      return null;
    }
    const u = s.board[t.side]?.[t.col]?.[t.idx];
    return u ? { side: t.side, col: t.col, idx: t.idx, unit: u } : null;
  };
  const targetUnits = () => targets.map(findUnit).filter(Boolean).map(f => f.unit);

  const locate = u => {
    for (const sd of ["blue", "red"])
      for (let ci = 0; ci < 3; ci++) {
        const ii = s.board[sd][ci].indexOf(u);
        if (ii >= 0) return { side: sd, col: ci, idx: ii, unit: u };
      }
    return null;
  };

  const dealDamage = (u, amount) => {
    if (!u || u._deathResolved) return;
    const loc = locate(u);
    if (!loc) return;
    u.hp -= amount;
    say(`${u.name}に${amount}ダメージ`);
    if (u.hp > 0) return;

    u._deathResolved = true; // on_death の連鎖で二重に発動・除去しない
    if (u.effect?.trigger === "on_death") {
      const cur = locate(u) || loc;
      const dctx = { ...ctx, board: s.board, side: cur.side, col: cur.col, idx: cur.idx };
      s = applyAction(u.effect, resolveTargets(u.effect.target, dctx), dctx, s);
    }
    if (u.isCore && !s.gameOver) s.gameOver = loc.side === "blue" ? "red" : "blue";

    const after = locate(u);
    if (after) {
      s.board[after.side][after.col].splice(after.idx, 1);
      if (!u.isCore) {
        const gk = after.side === "blue" ? "playerGrave" : "aiGrave";
        s = { ...s, [gk]: [...(s[gk] || []), unitToCard(u)] };
      }
    }
  };

  switch (effect.action) {
    case "damage": {
      const units = targetUnits(); // 先に全対象を確定してから当てる（indexずれ防止）
      units.forEach(u => dealDamage(u, effect.amount));
      break;
    }

    case "damage_multi": {
      let all = s.board[enem].flat().filter(Boolean);
      const magnets = all.filter(u => u.effect?.action === "magnet" && isPassive(u.effect));
      if (magnets.length > 0) all = magnets; // 磁力持ちがいればランダム対象はそちらへ
      const hits = new Map();
      for (let i = 0; i < (effect.times || 1) && all.length; i++) {
        const u = all[Math.floor(Math.random() * all.length)];
        hits.set(u, (hits.get(u) || 0) + 1);
      }
      hits.forEach((cnt, u) => dealDamage(u, effect.amount * cnt));
      break;
    }

    case "heal":
      targetUnits().forEach(u => {
        const v = effect.amount === "damage_dealt" ? (ctx.damageDealt || 0) : effect.amount;
        u.hp = Math.min(u.maxHp, u.hp + v);
      });
      break;

    case "atk_up":
      // 永続のATK上昇（条件付き効果の再計算で消えないよう基礎値も上げる）
      targetUnits().forEach(u => {
        u.atk += effect.amount;
        if (u.baseAtk != null) u.baseAtk += effect.amount;
      });
      break;

    case "atk_up_temp":
      targetUnits().forEach(u => {
        u.atk += effect.amount;
        u.atkTempUp = (u.atkTempUp || 0) + effect.amount;
      });
      break;

    case "gain_cost":
      s = side === "blue"
        ? { ...s, playerCost: (s.playerCost || 0) + effect.amount }
        : { ...s, aiCost: (s.aiCost || 0) + effect.amount };
      say(`コスト+${effect.amount}獲得`);
      break;

    case "draw": {
      const dk = side === "blue" ? "playerDeck" : "aiDeck";
      const hk = side === "blue" ? "playerHand" : "aiHand";
      const deck = [...(s[dk] || [])];
      const drawn = deck.splice(0, effect.amount || 1);
      s = { ...s, [dk]: deck, [hk]: [...(s[hk] || []), ...drawn] };
      say(`${drawn.length}枚ドロー`);
      break;
    }
    case "draw_all": {
      // 山札を全て引く（both: true なら両プレイヤー）。手札上限なし
      const sides = effect.both ? ["blue", "red"] : [side];
      sides.forEach(sd => {
        const dk = sd === "blue" ? "playerDeck" : "aiDeck";
        const hk = sd === "blue" ? "playerHand" : "aiHand";
        s = { ...s, [dk]: [], [hk]: [...(s[hk] || []), ...(s[dk] || [])] };
      });
      say(effect.both ? "お互いのプレイヤーが山札を全て引いた" : "山札を全て引いた");
      break;
    }
      
    case "recycle": {
      const gk = side === "blue" ? "playerGrave" : "aiGrave";
      const dk = side === "blue" ? "playerDeck" : "aiDeck";
      const attrs = attrList(effect.filter);
      const grave = s[gk] || [];
      const back = grave.filter(c => attrs.includes(c.attr));
      const deck = [...(s[dk] || [])];
      back.forEach(c => deck.splice(Math.floor(Math.random() * (deck.length + 1)), 0, c));
      s = { ...s, [gk]: grave.filter(c => !attrs.includes(c.attr)), [dk]: deck };
      say(`墓地の${back.length}枚をデッキに戻した`);
      break;
    }

    case "swap":
    case "swap_self": {
      // 自身（召喚時 / 場の能力）と対象（壁属性など）の位置を入れ替える
      const me = s.board[side]?.[col]?.[idx];
      const other = targets[0] ? findUnit(targets[0]) : null;
      if (me && other && other.unit !== me) {
        s.board[other.side][other.col][other.idx] = me;
        s.board[side][col][idx] = other.unit;
        say(`${me.name}が${other.unit.name}と位置を入れ替えた`);
      }
      break;
    }

    case "stun":
      targetUnits().forEach(u => {
        u.acted = true; u.stunned = true; u.rotateDeg = -90;
        say(`${u.name}がスタンした`);
      });
      break;

    case "unrotate":
      targetUnits().forEach(u => {
        u.rotateDeg = Math.min(0, (u.rotateDeg || 0) + 90);
        u.acted = false; u.stunned = false; u.actCount = 0;
        say(`${u.name}が行動可能に`);
      });
      break;

    default:
      break;
  }
  return s;
}

// ===== コスト軽減 =====
// 同種の軽減は重なるのが仕様（幼龍1体-1 / 2体-2 / 3体-3）。
// effect.maxStack があればその体数まで。攻撃時など passive でない効果は数えない。
export function calcPassiveCostReduction(card, side, board, grave = []) {
  let reduction = 0;
  const units = (board[side] || []).flat().filter(Boolean);
  const counted = new Set();
  units.forEach(u => {
    const e = u.effect;
    if (e?.action !== "cost_minus_attr" || !isPassive(e)) return;
    if (!attrList(e.filter).includes(card.attr)) return;
    const signature = `${JSON.stringify(e.filter || {})}|${e.amount || 1}|${e.maxStack || ""}`;
    if (counted.has(signature)) return;
    counted.add(signature);
    const stack = units.filter(x =>
      x.effect?.action === "cost_minus_attr" && isPassive(x.effect) &&
      JSON.stringify(x.effect.filter || {}) === JSON.stringify(e.filter || {}) &&
      (x.effect.amount || 1) === (e.amount || 1) &&
      (x.effect.maxStack || null) === (e.maxStack || null)).length;
    reduction += Math.min(e.maxStack || 99, stack) * (e.amount || 1);
  });
  // 手札のカード自身の効果: 墓地の指定属性の枚数ぶん軽減
  if (card.effect?.action === "cost_minus_by_grave" && isPassive(card.effect)) {
    const attrs = attrList(card.effect.filter);
    reduction += (grave || []).filter(c => attrs.includes(c.attr)).length * (card.effect.amount || 1);
  }
  return reduction;
}

// 実際に払うコスト（手札の表示・出せるかの判定にも使う）
export function getEffectiveCost(card, side, board, grave) {
  return Math.max(0, card.cost - calcPassiveCostReduction(card, side, board, grave || []));
}

export function calcForgeBonus(side, col, idx, board) {
  const adj = [board[side][col - 1]?.[idx], board[side][col + 1]?.[idx],
               board[side][col]?.[idx - 1], board[side][col]?.[idx + 1]];
  return adj.some(u => u?.effect?.action === "forge_adj" && isPassive(u.effect)) ? 1 : 0;
}

// ===== ユニット生成 =====
let counter = 1;
export function makeUnitFromCard(card) {
  return {
    uid: "u" + Math.random().toString(36).slice(2, 8) + (counter++), // 端末間で衝突しないID
    cardId: card.id,
    name: card.name,
    hp: card.hp, maxHp: card.hp,
    atk: card.atk, baseAtk: card.atk, atkTempUp: 0,
    hRange: card.hRange || 1,
    vRange: card.vRange || 1, baseVRange: card.vRange || 1,
    rangeType: card.rangeType || "rect",
    dRange: card.dRange || 1,
    type: card.type, attr: card.attr,
    effect: card.effect || null,
    conditional: card.conditional || null,
    tags: [...(card.tags || [])], baseTags: [...(card.tags || [])],
    desc: card.desc || "",
    cost: card.cost, originalCost: card.cost,
    image: card.image || null,
    skin: card.skin || null,
    isCore: card.id === "core",
    isFacility: card.type === "facility",
    acted: false, moved: false, stunned: false, overclocked: false,
    rotateDeg: 0, actCount: 0,
    summonedTurn: null,
    src: { ...card },   // 墓地送り・山札戻しで元のカードに復元するため
    _k: card._k || ("k" + Math.random().toString(36).slice(2, 8) + (counter++)),
  };
}

export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
