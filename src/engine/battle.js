import { TYPES, MAX_TURNS, getGeneratorCost } from '../constants/index.js';
import { makeUnitFromCard, shuffle, resolveTargets, applyAction,
         calcForgeBonus, calcPassiveCostReduction, getEffectiveCost,
         unitToCard } from './effects.js';
import { applyConditionals } from './conditionals.js';

export function cloneBoard(board) {
  return {
    blue: board.blue.map(col => col.map(u => ({ ...u }))),
    red:  board.red.map(col  => col.map(u => ({ ...u }))),
  };
}


// ===== 射程 =====
const isTank = u => u && (u.type === TYPES.TANK || u.tags?.includes("タンク"));

function effectiveVRange(attackerSide, targetCol, baseVRange, board) {
  const enem = attackerSide === "blue" ? "red" : "blue";
  for (let i = 0; i < board[enem][targetCol].length; i++) {
    if (isTank(board[enem][targetCol][i])) return Math.min(baseVRange, i + 1);
  }
  return baseVRange;
}

export function getValidTargets(side, col, idx, hRange, vRange, board) {
  const enem = side === "blue" ? "red" : "blue";
  const targets = [];
  const halfH = (hRange - 1) / 2;
  if (vRange - idx - 1 < 0) return targets;
  for (let c = 0; c < 3; c++) {
    if (Math.abs(c - col) > halfH) continue;
    const ev = effectiveVRange(side, c, vRange, board);
    const maxDepth = ev - idx - 1;
    if (maxDepth < 0) continue;
    for (let pe = 0; pe <= Math.min(2, maxDepth); pe++) {
      if (board[enem][c][pe]) targets.push({ col: c, idx: pe });
    }
  }
  return targets;
}

export function getDiamondTargets(side, col, idx, dRange, board) {
  const enem = side === "blue" ? "red" : "blue";
  const key = (s, c, i) => `${s},${c},${i}`;
  const dist = new Map([[key(side, col, idx), 0]]);
  const queue = [{ s: side, c: col, i: idx }];
  const targets = [];
  let qi = 0;
  while (qi < queue.length) {
    const cur = queue[qi++];
    const d = dist.get(key(cur.s, cur.c, cur.i));
    if (d >= dRange) continue;
    const nbs = [];
    if (cur.i > 0) nbs.push({ s: cur.s, c: cur.c, i: cur.i - 1 });
    if (cur.i < 2) nbs.push({ s: cur.s, c: cur.c, i: cur.i + 1 });
    if (cur.c > 0) nbs.push({ s: cur.s, c: cur.c - 1, i: cur.i });
    if (cur.c < 2) nbs.push({ s: cur.s, c: cur.c + 1, i: cur.i });
    if (cur.i === 0) nbs.push({ s: cur.s === "blue" ? "red" : "blue", c: cur.c, i: 0 });
    for (const nb of nbs) {
      if (nb.c < 0 || nb.c > 2 || nb.i < 0 || nb.i > 2) continue;
      const nk = key(nb.s, nb.c, nb.i);
      if (dist.has(nk)) continue;
      dist.set(nk, d + 1);
      const unit = board[nb.s][nb.c][nb.i];
      if (nb.s === enem && unit) targets.push({ col: nb.c, idx: nb.i });
      if (!isTank(unit)) queue.push(nb);
    }
  }
  return targets;
}

export function getAttackTargets(side, col, idx, unit, board) {
  if (!unit || unit.atk <= 0) return [];
  if (unit.rangeType === "diamond")
    return getDiamondTargets(side, col, idx, unit.dRange || 1, board);
  return getValidTargets(side, col, idx, unit.hRange, unit.vRange, board);
}

// ===== 移動 =====
// 縦移動は隣に別のユニットがいる場合のみ（入れ替え）。横移動は隣の列の空きがあれば可
export function getMovable(side, col, idx, board) {
  const unit = board[side][col][idx];
  if (!unit || unit.isFacility || unit.moved) return [];
  const result = [];
  [[0, -1], [0, 1], [-1, 0], [1, 0]].forEach(([dc, di]) => {
    const nc = col + dc, ni = idx + di;
    if (nc < 0 || nc > 2 || ni < 0 || ni > 2) return;
    if (dc === 0) {
      if (ni < board[side][col].length) result.push({ col: nc, idx: ni });
    } else if (board[side][nc].length < 3) {
      result.push({ col: nc, idx: Math.min(ni, board[side][nc].length) });
    }
  });
  return result;
}

export function rowToCoord(row) {
  return row < 3 ? { side: "red", idx: 2 - row } : { side: "blue", idx: row - 3 };
}

export function buildDeck(pool, counts) {
  const list = [];
  pool.forEach(c => {
    const n = counts[c.id] || 0;
    for (let i = 0; i < n; i++) list.push({ ...c, _k: `k${Math.random().toString(36).slice(2, 8)}-${list.length}` });
  });
  return shuffle(list);
}

// ===== 勝敗 =====
export function checkVictory(board, turn) {
  const blueCore = board.blue.flat().find(u => u?.isCore);
  const redCore  = board.red.flat().find(u => u?.isCore);
  if (!blueCore) return { over: true, winner: "red",  reason: "コア破壊" };
  if (!redCore)  return { over: true, winner: "blue", reason: "コア破壊" };
  if (turn > MAX_TURNS) {
    if (blueCore.hp > redCore.hp) return { over: true, winner: "blue", reason: "判定勝ち（コアHP）" };
    if (redCore.hp > blueCore.hp) return { over: true, winner: "red",  reason: "判定勝ち（コアHP）" };
    const bHP = board.blue.flat().reduce((s, u) => s + (u?.hp || 0), 0);
    const rHP = board.red.flat().reduce((s, u)  => s + (u?.hp || 0), 0);
    if (bHP > rHP) return { over: true, winner: "blue", reason: "判定勝ち（場HP合計）" };
    if (rHP > bHP) return { over: true, winner: "red",  reason: "判定勝ち（場HP合計）" };
    return { over: true, winner: "draw", reason: "引き分け" };
  }
  return { over: false };
}

// ===== ターン開始 =====
export function applyTurnStart(state, side, generatorType) {
  // ターン上限を超えたら新しいターンを始めず判定で決着（25ターン終了時点で判定）
  if (state.turn > MAX_TURNS && !state.gameOver) {
    const vc = checkVictory(state.board, state.turn);
    if (vc.over) return { ...state, gameOver: vc.winner, log: [...state.log, vc.reason] };
  }
  const hand = side === "blue" ? [...state.playerHand] : [...state.aiHand];
  const deck = side === "blue" ? [...state.playerDeck] : [...state.aiDeck];
  let cost = side === "blue" ? state.playerCost : state.aiCost;
  let otherCost = side === "blue" ? state.aiCost : state.playerCost;
  const log = [...state.log];
  const board = cloneBoard(state.board);

  if (deck.length > 0) hand.push(deck.shift());

  // 発電機: ターンが始まるたびに（自分のターンも相手のターンも）、
  // 両プレイヤーが自分の発電機の分のコストを得る
  const gBlue = getGeneratorCost(state.playerGenerator || "water", state.turn);
  const gRed  = getGeneratorCost(state.aiGenerator || "water", state.turn);
  cost      += side === "blue" ? gBlue : gRed;
  otherCost += side === "blue" ? gRed : gBlue;
  log.push(`ターン${state.turn}: 🔵+${gBlue} / 🔴+${gRed}`);

  // 回転を時計回り90度戻す（0度は超えない）・行動状態リセット
  // スタン中はこのターンの行動を失う（リセットで即解除しない）
  board[side].forEach(col => col.forEach(u => {
    if (!u) return;
    u.abilityUsed = false;
    u.moved = false; u.actCount = 0;
    if (u.stunned) {
      u.stunned = false; u.acted = true; u.rotateDeg = -90;
    } else {
      u.rotateDeg = Math.min(0, (u.rotateDeg || 0) + 90);
      u.acted = false;
    }
  }));

  const upd = side === "blue"
    ? { playerHand: hand, playerDeck: deck, playerCost: cost, aiCost: otherCost }
    : { aiHand: hand, aiDeck: deck, aiCost: cost, playerCost: otherCost };
  let newState = { ...state, board, log, ...upd, phase: "summon" };

  // 施設の毎ターン効果。ドロー・コスト・墓地などの結果を次の効果へ引き継ぐ
  // （効果前の手札/山札/コストで上書きして結果を消さない）
  const facilities = board[side].flat().filter(u => u?.effect?.trigger === "turn_start");
  for (const u of facilities) {
    if (newState.gameOver) break;
    let pos = null;
    board[side].forEach((c, ci) => {
      const ii = c.indexOf(u);
      if (ii >= 0) pos = { col: ci, idx: ii };
    });
    if (!pos) continue; // 先の効果で破壊されていたら発動しない
    const ctx = {
      board, side, col: pos.col, idx: pos.idx, log,
      hand: side === "blue" ? newState.playerHand : newState.aiHand,
      grave: side === "blue" ? newState.playerGrave : newState.aiGrave,
    };
    const targets = resolveTargets(u.effect.target || "self", ctx);
    newState = applyAction(u.effect, targets, ctx, newState);
  }

  applyConditionals(newState, side);
  return newState;
}

// ===== 召喚 =====
export function summonUnit(state, side, handIndex, col, insertIdx) {
  if (state.gameOver || col < 0 || col > 2) return state;
  const hand = side === "blue" ? [...state.playerHand] : [...state.aiHand];
  const card = hand[handIndex];
  if (!card || card.type === TYPES.SPELL || card.type === TYPES.MAGIC) return state;
  if (state.board[side][col].length >= 3) return state; // 列が満員なら4体目は出せない

  const cost = side === "blue" ? state.playerCost : state.aiCost;
  const grave = side === "blue" ? [...(state.playerGrave || [])] : [...(state.aiGrave || [])];

  const reduction = calcPassiveCostReduction(card, side, state.board, grave);
  const finalCost = Math.max(0, card.cost - reduction);
  if (cost < finalCost) return state;

  const board = cloneBoard(state.board);
  const log = [...state.log];
  const unit = makeUnitFromCard(card);
  unit.summonedTurn = state.turn;
  if (!unit.tags?.includes("先制")) { unit.rotateDeg = -90; unit.acted = true; }

  const at = Math.min(insertIdx ?? board[side][col].length, board[side][col].length);
  board[side][col].splice(at, 0, unit);
  hand.splice(handIndex, 1);
  log.push(`${card.name}を召喚`);

  const costUpd = side === "blue"
    ? { playerHand: hand, playerCost: cost - finalCost, playerGrave: grave }
    : { aiHand: hand, aiCost: cost - finalCost, aiGrave: grave };
  let ns = { ...state, board, log, ...costUpd };

  if (card.effect?.trigger === "on_summon") {
    // 効果前の手札/墓地ではなく、召喚・支払い後の状態を渡す（ドロー等を消さない）
    const ctx = { board, side, col, idx: at, log,
      hand: side === "blue" ? ns.playerHand : ns.aiHand,
      grave: side === "blue" ? ns.playerGrave : ns.aiGrave };
    const targets = resolveTargets(card.effect.target, ctx);
    ns = applyAction(card.effect, targets, ctx, ns);
  }

  const vc = checkVictory(ns.board, state.turn);
  if (vc.over && !ns.gameOver) ns = { ...ns, gameOver: vc.winner };
  applyConditionals(ns, side);
  return ns;
}

// ===== 攻撃 =====
export function attackUnit(state, side, atkCol, atkIdx, defCol, defIdx) {
  if (state.gameOver) return state;
  const enem = side === "blue" ? "red" : "blue";
  const board = cloneBoard(state.board);
  const log = [...state.log];
  const attacker = board[side][atkCol]?.[atkIdx];
  const defender = board[enem][defCol]?.[defIdx];
  if (!attacker || !defender || attacker.atk <= 0 || attacker.acted || attacker.stunned) return state;
  const locate = u => {
    for (const sd of ["blue", "red"])
      for (let ci = 0; ci < 3; ci++) {
        const ii = board[sd][ci].indexOf(u);
        if (ii >= 0) return { side: sd, col: ci, idx: ii };
      }
    return null;
  };

  const dmg = attacker.atk + calcForgeBonus(side, atkCol, atkIdx, board);
  defender.hp -= dmg;
  log.push(`${attacker.name}→${defender.name}に${dmg}ダメージ`);

  // 行動消費・回転
  attacker.actCount = (attacker.actCount || 0) + 1;
  const has2act = attacker.tags?.includes("2回行動");
  const recoil = attacker.tags?.includes("反動");
  if (!(has2act && attacker.actCount < 2)) {
    attacker.acted = true;
    attacker.rotateDeg = (attacker.rotateDeg || 0) - (recoil ? 180 : 90);
  }

  let ns = { ...state, board, log };

  // 機械属リンク（隣接する機械属性の link_machine 効果。結果は ns に引き継ぐ）
  if (attacker.attr === "machine") {
    const linked = [[atkCol - 1, atkIdx], [atkCol + 1, atkIdx], [atkCol, atkIdx - 1], [atkCol, atkIdx + 1]]
      .map(([c2, i2]) => board[side][c2]?.[i2])
      .filter(u => u && u.attr === "machine" && u.effect?.trigger === "link_machine");
    for (const u of linked) {
      if (ns.gameOver) break;
      const pos = locate(u);
      if (!pos) continue; // 先の効果で破壊されていたら発動しない
      const ctx = { board, side, col: pos.col, idx: pos.idx, log,
        hand: side === "blue" ? ns.playerHand : ns.aiHand,
        grave: side === "blue" ? ns.playerGrave : ns.aiGrave };
      ns = applyAction(u.effect, resolveTargets(u.effect.target, ctx), ctx, ns);
    }
  }

  // 攻撃時効果（攻撃者が効果で破壊されていたら発動しない）
  if (attacker.effect?.trigger === "on_attack" && !ns.gameOver && locate(attacker)) {
    const pos = locate(attacker);
    const ctx = { board, side, col: pos.col, idx: pos.idx, log, damageDealt: dmg,
      hand: side === "blue" ? ns.playerHand : ns.aiHand,
      grave: side === "blue" ? ns.playerGrave : ns.aiGrave };
    ns = applyAction(attacker.effect, resolveTargets(attacker.effect.target, ctx), ctx, ns);
  }

  // 破壊（リンク/攻撃時効果で既に破壊・除去済みなら on_death を二重に発動しない）
  if (defender.hp <= 0 && !defender._deathResolved && locate(defender)) {
    defender._deathResolved = true;
    if (defender.effect?.trigger === "on_death") {
      const pos = locate(defender);
      const ctx = { board, side: enem, col: pos.col, idx: pos.idx, log,
        hand: enem === "blue" ? ns.playerHand : ns.aiHand,
        grave: enem === "blue" ? ns.playerGrave : ns.aiGrave };
      ns = applyAction(defender.effect, resolveTargets(defender.effect.target, ctx), ctx, ns);
    }
    if (defender.isCore && !ns.gameOver) ns = { ...ns, gameOver: side };
    const pos = locate(defender);
    if (pos) {
      board[pos.side][pos.col].splice(pos.idx, 1);
      if (!defender.isCore) {
        const gk = enem === "blue" ? "playerGrave" : "aiGrave";
        ns = { ...ns, [gk]: [...(ns[gk] || []), unitToCard(defender)] };
      }
    }
  }

  const vc = checkVictory(board, state.turn);
  if (vc.over && !ns.gameOver) ns = { ...ns, gameOver: vc.winner };
  applyConditionals(ns, side);
  return ns;
}

// ===== スペル/魔法 =====
export function activateCard(state, side, handIndex, targetInfo) {
  if (state.gameOver) return state;
  const hand = side === "blue" ? [...state.playerHand] : [...state.aiHand];
  const card = hand[handIndex];
  if (!card || (card.type !== TYPES.SPELL && card.type !== TYPES.MAGIC)) return state;

  const grave = side === "blue" ? [...(state.playerGrave || [])] : [...(state.aiGrave || [])];
  const cost = side === "blue" ? state.playerCost : state.aiCost;
  const effCost = getEffectiveCost(card, side, state.board, grave);
  if (cost < effCost) return state;

  const board = cloneBoard(state.board);
  const log = [...state.log, `${card.name}を使用`];
  const ctx = { board, side, col: targetInfo?.col, idx: targetInfo?.idx, hand, grave, log, selectedTarget: targetInfo };

  const e = card.effect;
  let targets = [];
  if (e) {
    targets = (targetInfo && e.target?.startsWith("select_"))
      ? [{ side: targetInfo.side, col: targetInfo.col, idx: targetInfo.idx,
           uid: board[targetInfo.side]?.[targetInfo.col]?.[targetInfo.idx]?.uid }]
      : resolveTargets(e.target || "self", ctx);
  }

  const paid = side === "blue" ? { playerCost: cost - effCost } : { aiCost: cost - effCost };
  let ns = applyAction(e || {}, targets, ctx, { ...state, board, log, ...paid });

  if (card.type === "spell") {
    const hk = side === "blue" ? "playerHand" : "aiHand";
    const gk = side === "blue" ? "playerGrave" : "aiGrave";
    const h = [...(ns[hk] || [])];
    // ドロー等で増えた手札から使用したスペルだけを除く（_k が無いカードは位置で除く）
    let hi = card._k ? h.findIndex(c => c._k === card._k) : handIndex;
    if (hi < 0 || hi >= h.length) hi = h.indexOf(card);
    if (hi >= 0) h.splice(hi, 1);
    ns = { ...ns, [hk]: h, [gk]: [...(ns[gk] || []), card] };
  }

  const vc = checkVictory(ns.board, state.turn);
  if (vc.over && !ns.gameOver) ns = { ...ns, gameOver: vc.winner };
  applyConditionals(ns, side);
  return ns;
}
