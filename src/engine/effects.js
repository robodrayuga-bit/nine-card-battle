import { ATTRS } from '../constants/index.js';

export const otherSide = side => (side === "blue" ? "red" : "blue");

// 盤面上のユニットを uid で探す（列の splice で index がずれても追跡できる）
export function findUnit(board, uid) {
  if (!uid) return null;
  for (const side of ["blue", "red"]) {
    for (let col = 0; col < 3; col++) {
      const idx = (board[side][col] || []).findIndex(u => u?.uid === uid);
      if (idx >= 0) return { side, col, idx, unit: board[side][col][idx] };
    }
  }
  return null;
}

function targetOf(board, side, col, idx) {
  const unit = board[side]?.[col]?.[idx];
  return unit ? { side, col, idx, uid: unit.uid, unit } : null;
}

// ============ ターゲット解決 ============
export function resolveTargets(target, ctx) {
  const { board, side, col, idx, hand } = ctx;
  const enem = otherSide(side);
  const magnets = board[enem].flat().filter(u => u?.effect?.action === "magnet");

  function allEnemyUnits() {
    const units = [];
    board[enem].forEach((c, ci) => c.forEach((u, ii) => { if (u) units.push(targetOf(board, enem, ci, ii)); }));
    return units.filter(Boolean);
  }
  function pickRandom(list) {
    if (list.length === 0) return null;
    if (magnets.length > 0) {
      const mList = list.filter(t => magnets.some(m => t.uid === m.uid));
      if (mList.length > 0) return mList[Math.floor(Math.random() * mList.length)];
    }
    return list[Math.floor(Math.random() * list.length)];
  }

  switch (target) {
    case "self":              return [targetOf(board, side, col, idx)].filter(Boolean);
    case "random_enemy":      return [pickRandom(allEnemyUnits())].filter(Boolean);
    case "all_enemy_front":   return board[enem].map((c, ci) => targetOf(board, enem, ci, 0)).filter(Boolean);
    case "enemy_core":        return board[enem].flatMap((c, ci) => c.map((u, ii) => u?.isCore ? targetOf(board, enem, ci, ii) : null)).filter(Boolean);
    case "adj_all": {
      // 自陣内の上下左右 + 前列同士が向かい合う敵前列のみ
      const adj = [];
      [[col - 1, idx], [col + 1, idx], [col, idx - 1], [col, idx + 1]].forEach(([c2, i2]) => {
        if (c2 >= 0 && c2 < 3 && i2 >= 0 && i2 < 3) {
          const t = targetOf(board, side, c2, i2);
          if (t) adj.push(t);
        }
      });
      if (idx === 0) {
        const t = targetOf(board, enem, col, 0);
        if (t) adj.push(t);
      }
      return adj;
    }
    case "adj_wall": {
      const adj = [];
      [[col - 1, idx], [col + 1, idx], [col, idx - 1], [col, idx + 1]].forEach(([c2, i2]) => {
        if (c2 >= 0 && c2 < 3 && i2 >= 0 && i2 < 3 && board[side][c2]?.[i2]?.attr === ATTRS.WALL) {
          const t = targetOf(board, side, c2, i2);
          if (t) adj.push(t);
        }
      });
      return adj;
    }
    case "enemy_front_col":   return [targetOf(board, enem, col, 0)].filter(Boolean);
    case "hand":              return hand ? [{ hand: true }] : [];
    case "grave":             return [{ grave: true }];
    default:                  return [];
  }
}

// ============ アクション実行 ============
// state を受け取り新しい state を返す。board は呼び出し側で clone 済みの前提。
export function applyAction(effect, targets, ctx, state) {
  if (!effect || !effect.action) return state;
  const { side, col, idx, log } = ctx;
  let s = { ...state };
  const enem = otherSide(side);

  // uid で現在の位置を引き直してダメージ。破壊時は先に除いてから on_death を処理し、
  // index ずれ・二重発動・勝者判定の逆転を防ぐ。
  const dealDamageToUid = (uid, amount) => {
    const found = findUnit(s.board, uid);
    if (!found) return false;
    const { side: tside, col: tcol, idx: tidx, unit: u } = found;
    u.hp -= amount;
    log.push(`${u.name}に${amount}ダメージ`);
    if (u.hp > 0) return false;
    s.board[tside][tcol].splice(tidx, 1);
    log.push(`${u.name}を撃破`);
    if (u.isCore && !s.gameOver) s.gameOver = otherSide(tside);
    if (u.effect?.trigger === "on_death") {
      const deathCtx = { ...ctx, board: s.board, side: tside, col: tcol, idx: tidx, selfUid: u.uid, log };
      s = applyAction(u.effect, resolveTargets(u.effect.target, deathCtx), deathCtx, s);
    }
    return true;
  };
  const targetUid = t => t?.uid || s.board[t?.side]?.[t?.col]?.[t?.idx]?.uid;

  switch (effect.action) {
    case "damage": {
      const uids = (targets || []).map(targetUid).filter(Boolean);
      uids.forEach(uid => dealDamageToUid(uid, effect.amount));
      break;
    }
    case "damage_multi": {
      for (let i = 0; i < (effect.times || 1); i++) {
        const alive = s.board[enem].flat().filter(Boolean);
        if (alive.length === 0) break;
        const magnets = alive.filter(u => u.effect?.action === "magnet");
        const pool = magnets.length > 0 ? magnets : alive;
        dealDamageToUid(pool[Math.floor(Math.random() * pool.length)].uid, effect.amount);
      }
      break;
    }
    case "heal":
      (targets || []).forEach(t => {
        const f = findUnit(s.board, targetUid(t));
        if (f) f.unit.hp = Math.min(f.unit.maxHp, f.unit.hp + (effect.amount === "damage_dealt" ? ctx.damageDealt || 0 : effect.amount));
      });
      break;
    case "atk_up":
      (targets || []).forEach(t => {
        const f = findUnit(s.board, targetUid(t));
        if (f) f.unit.atk += effect.amount;
      });
      break;
    case "atk_up_temp":
      (targets || []).forEach(t => {
        const f = findUnit(s.board, targetUid(t));
        if (f) { f.unit.atk += effect.amount; f.unit.atkTempUp = (f.unit.atkTempUp || 0) + effect.amount; }
      });
      break;
    case "gain_cost":
      if (side === "blue") s.playerCost = (s.playerCost || 0) + effect.amount;
      else s.aiCost = (s.aiCost || 0) + effect.amount;
      log.push(`コスト+${effect.amount}獲得`);
      break;
    case "draw": {
      const deck = side === "blue" ? [...(s.playerDeck || [])] : [...(s.aiDeck || [])];
      const drawn = deck.splice(0, effect.amount);
      if (side === "blue") { s.playerDeck = deck; s.playerHand = [...(s.playerHand || []), ...drawn]; }
      else                 { s.aiDeck = deck;     s.aiHand    = [...(s.aiHand || []),    ...drawn]; }
      log.push(`${drawn.length}枚ドロー`);
      break;
    }
    case "recycle": {
      const gr = side === "blue" ? [...(s.playerGrave || [])] : [...(s.aiGrave || [])];
      const attrs = Array.isArray(effect.filter?.attr) ? effect.filter.attr : [effect.filter?.attr];
      const recycled = gr.filter(c => attrs.includes(c.attr));
      const remaining = gr.filter(c => !attrs.includes(c.attr));
      const deck = side === "blue" ? [...(s.playerDeck || [])] : [...(s.aiDeck || [])];
      recycled.forEach(c => deck.splice(Math.floor(Math.random() * (deck.length + 1)), 0, c));
      if (side === "blue") { s.playerGrave = remaining; s.playerDeck = deck; }
      else                 { s.aiGrave = remaining;     s.aiDeck = deck; }
      log.push(`墓地の${recycled.length}枚をデッキに戻した`);
      break;
    }
    case "free_summon": {
      const h = side === "blue" ? [...(s.playerHand || [])] : [...(s.aiHand || [])];
      const filter = effect.filter || {};
      const attrs = filter.attr ? (Array.isArray(filter.attr) ? filter.attr : [filter.attr]) : null;
      const hi = h.findIndex(c =>
        c.type !== "spell" && c.type !== "magic" && (c.hp || 0) > 0 &&
        (!attrs || attrs.includes(c.attr)) &&
        (!filter.name || c.name === filter.name) &&
        (filter.maxCost === undefined || c.cost <= filter.maxCost));
      if (hi >= 0) {
        const card = h[hi];
        for (let ci = 0; ci < 3; ci++) {
          if (s.board[side][ci].length < 3) {
            const unit = makeUnitFromCard(card);
            unit.summonedTurn = s.turn ?? ctx.turn ?? null;
            s.board[side][ci].push(unit);
            h.splice(hi, 1);
            log.push(`${card.name}を無償召喚`);
            break;
          }
        }
        if (side === "blue") s.playerHand = h; else s.aiHand = h;
      }
      break;
    }
    case "growth": {
      const selfFound = findUnit(s.board, ctx.selfUid) || targetOf(s.board, side, col, idx);
      if (!selfFound) break;
      const h = side === "blue" ? [...(s.playerHand || [])] : [...(s.aiHand || [])];
      const gr = side === "blue" ? [...(s.playerGrave || [])] : [...(s.aiGrave || [])];
      const attrs = Array.isArray(effect.filter?.attr) ? effect.filter.attr : [effect.filter?.attr];
      const candidates = h
        .filter(c => c.type !== "spell" && c.type !== "magic" && (c.hp || 0) > 0 &&
                     attrs.includes(c.attr) && c.cost <= (effect.maxCost || 99))
        .sort((a, b) => b.cost - a.cost);
      if (candidates.length > 0) {
        const card = candidates[0];
        const hi2 = h.findIndex(c => c._k === card._k);
        const self = s.board[side][selfFound.col].splice(selfFound.idx, 1)[0];
        if (self) gr.push(self);
        const unit = makeUnitFromCard(card);
        unit.summonedTurn = s.turn ?? ctx.turn ?? null;
        unit.acted = true; // 成長直後の再成長・行動を防ぐ
        s.board[side][selfFound.col].splice(Math.min(selfFound.idx, s.board[side][selfFound.col].length), 0, unit);
        if (hi2 >= 0) h.splice(hi2, 1);
        log.push(`${self?.name}が成長→${card.name}召喚`);
        if (side === "blue") { s.playerHand = h; s.playerGrave = gr; }
        else                 { s.aiHand = h;     s.aiGrave = gr; }
      } else {
        log.push("成長: 手札に条件カードなし");
        s.growthFailed = true;
      }
      break;
    }
    case "swap":
    case "swap_self": {
      const selfFound = findUnit(s.board, ctx.selfUid) || targetOf(s.board, side, col, idx);
      const t = (targets || [])[0];
      const otherFound = t ? findUnit(s.board, targetUid(t)) : null;
      if (selfFound && otherFound && selfFound.unit.uid !== otherFound.unit.uid) {
        const a = s.board[selfFound.side][selfFound.col][selfFound.idx];
        const b = s.board[otherFound.side][otherFound.col][otherFound.idx];
        s.board[selfFound.side][selfFound.col][selfFound.idx] = b;
        s.board[otherFound.side][otherFound.col][otherFound.idx] = a;
        log.push(`${a.name}と${b.name}の位置を入れ替えた`);
      }
      break;
    }
    case "cost_minus_attr": {
      // 攻撃時効果（ゴーレム）: 次に召喚する対象属性カードのコストを下げる
      const attrs = Array.isArray(effect.filter?.attr) ? effect.filter.attr : [effect.filter?.attr];
      const key = side === "blue" ? "playerNextDiscount" : "aiNextDiscount";
      const prev = s[key];
      s[key] = {
        attrs,
        amount: (prev && JSON.stringify(prev.attrs) === JSON.stringify(attrs) ? prev.amount : 0) + (effect.amount || 1),
      };
      log.push(`次に召喚する${attrs.join("/")}属性のコスト-${s[key].amount}`);
      break;
    }
    case "forge_adj":
    case "magnet":
    case "atk_plus_by_field":
      break; // passive: 攻撃時などに参照
    default:
      break;
  }
  return s;
}

// ============ パッシブ効果の計算 ============
// 同種のコスト軽減は重なるのが仕様（幼龍1体-1 / 2体-2 / 3体-3、上限maxStack）。
// ただし効果の種類ごとに1回だけ計算し、各ユニットごとに二重に数えない。
export function calcPassiveCostReduction(card, side, board, grave) {
  let reduction = 0;
  const units = board[side].flat().filter(Boolean);
  const counted = new Set();
  units.forEach(u => {
    const e = u.effect;
    if (!e || e.trigger !== "passive") return;
    const signature = `${e.action}|${JSON.stringify(e.filter || {})}|${e.amount || 1}|${e.maxStack || ""}`;
    if (counted.has(signature)) return;
    if (e.action === "cost_minus_attr") {
      const attrs = Array.isArray(e.filter?.attr) ? e.filter.attr : [e.filter?.attr];
      if (attrs.includes(card.attr)) {
        counted.add(signature);
        const stack = units.filter(x =>
          x.effect?.action === "cost_minus_attr" &&
          JSON.stringify(x.effect.filter || {}) === JSON.stringify(e.filter || {}) &&
          (x.effect.amount || 1) === (e.amount || 1) &&
          (x.effect.maxStack || null) === (e.maxStack || null)).length;
        reduction += Math.min(e.maxStack || 99, stack) * (e.amount || 1);
      }
    } else if (e.action === "cost_minus_by_grave" && card.attr === u.attr) {
      counted.add(signature);
      const attrs2 = Array.isArray(e.filter?.attr) ? e.filter.attr : [e.filter?.attr];
      reduction += (grave || []).filter(c => attrs2.includes(c.attr)).length;
    }
  });
  return reduction;
}

// 次回召喚割引（ゴーレム）を含めた実効コスト
export function effectiveSummonCost(card, side, state) {
  const grave = side === "blue" ? state.playerGrave || [] : state.aiGrave || [];
  let reduction = calcPassiveCostReduction(card, side, state.board, grave);
  const discount = side === "blue" ? state.playerNextDiscount : state.aiNextDiscount;
  if (discount && discount.attrs?.includes(card.attr)) reduction += discount.amount || 0;
  return Math.max(0, card.cost - reduction);
}

export function calcForgeBonus(side, col, idx, board) {
  const adj = [board[side][col - 1]?.[idx], board[side][col + 1]?.[idx], board[side][col]?.[idx - 1], board[side][col]?.[idx + 1]];
  return adj.filter(u => u?.effect?.action === "forge_adj").length > 0 ? 1 : 0;
}

// 龍王など: 場の同属性ユニット（自分以外）1体につきATK+1
export function calcFieldAtkBonus(unit, side, board) {
  if (unit?.effect?.action !== "atk_plus_by_field") return 0;
  const attrs = Array.isArray(unit.effect.filter?.attr)
    ? unit.effect.filter.attr : [unit.effect.filter?.attr || unit.attr];
  return board[side].flat().filter(u => u && u.uid !== unit.uid && attrs.includes(u.attr)).length;
}

// ============ ユニット生成 ============
let uid = 1;
const uniqueSuffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${uid++}`;
export function makeUnitFromCard(card) {
  return {
    uid: "u" + uniqueSuffix(), // PVPで両クライアントが同じuidを作らないようランダム化
    cardId: card.id,
    name: card.name,
    cost: card.cost || 0,
    hp: card.hp,
    maxHp: card.hp,
    atk: card.atk,
    hRange: card.hRange || 1,
    vRange: card.vRange || 1,
    rangeType: card.rangeType || "rect",
    dRange: card.dRange || 1,
    type: card.type,
    attr: card.attr,
    effect: card.effect || null,
    isCore: card.id === "core",
    isFacility: card.type === "facility",
    acted: false,
    summonedTurn: null,
    image: card.image || null,
    _k: "k" + uniqueSuffix(),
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
