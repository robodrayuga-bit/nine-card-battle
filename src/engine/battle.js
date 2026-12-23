import { TYPES, MAX_TURNS, getGeneratorCost } from '../constants/index.js';
import { makeUnitFromCard, shuffle, resolveTargets, applyAction, calcForgeBonus, calcFieldAtkBonus, effectiveSummonCost, findUnit, otherSide } from './effects.js';

// ============ 盤面クローン ============
export function cloneBoard(board) {
  return {
    blue: board.blue.map(col => col.map(u => ({ ...u }))),
    red:  board.red.map(col  => col.map(u => ({ ...u }))),
  };
}

// ============ 射程計算 ============
function effectiveVRange(attackerSide, targetCol, baseVRange, board) {
  const enem = attackerSide === "blue" ? "red" : "blue";
  for (let i = 0; i < board[enem][targetCol].length; i++) {
    if (board[enem][targetCol][i].type === TYPES.TANK)
      return Math.min(baseVRange, i + 1);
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

// BFS（距離射程）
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
    const neighbors = [];
    if (cur.i > 0) neighbors.push({ s: cur.s, c: cur.c, i: cur.i - 1 });
    if (cur.i < 2) neighbors.push({ s: cur.s, c: cur.c, i: cur.i + 1 });
    if (cur.c > 0) neighbors.push({ s: cur.s, c: cur.c - 1, i: cur.i });
    if (cur.c < 2) neighbors.push({ s: cur.s, c: cur.c + 1, i: cur.i });
    // 陣をまたぐ（前→敵陣）
    if (cur.i === 0) {
      const os = cur.s === "blue" ? "red" : "blue";
      neighbors.push({ s: os, c: cur.c, i: 0 });
    }
    for (const nb of neighbors) {
      if (nb.c < 0 || nb.c > 2 || nb.i < 0 || nb.i > 2) continue;
      const nk = key(nb.s, nb.c, nb.i);
      if (dist.has(nk)) continue;
      dist.set(nk, d + 1);
      const unit = board[nb.s][nb.c][nb.i];
      if (nb.s === enem && unit) targets.push({ col: nb.c, idx: nb.i });
      if (!unit || unit.type !== TYPES.TANK) queue.push(nb);
    }
  }
  return targets;
}

export function getAttackTargets(side, col, idx, unit, board) {
  if (unit.rangeType === "diamond")
    return getDiamondTargets(side, col, idx, unit.dRange || 1, board);
  return getValidTargets(side, col, idx, unit.hRange, unit.vRange, board);
}

// ============ 移動可能マス ============
export function getMovable(side, col, idx, board) {
  const unit = board[side][col][idx];
  if (!unit || unit.isFacility) return [];
  const result = [];
  [[0,-1],[0,1],[-1,0],[1,0]].forEach(([dc, di]) => {
    const nc = col + dc, ni = idx + di;
    if (nc < 0 || nc > 2 || ni < 0 || ni > 2) return;
    if (dc === 0) result.push({ col: nc, idx: ni });
    else if (board[side][nc].length < 3) result.push({ col: nc, idx: Math.min(ni, board[side][nc].length) });
  });
  return result;
}

// ============ 行変換 ============
export function rowToCoord(row) {
  return row < 3 ? { side: "red", idx: 2 - row } : { side: "blue", idx: row - 3 };
}

// ============ デッキ構築 ============
export function buildDeck(pool, counts) {
  const list = [];
  pool.forEach(c => {
    const n = counts[c.id] || 0;
    for (let i = 0; i < n; i++) list.push({ ...c, _k: `k${Math.random()}` });
  });
  return shuffle(list);
}

// ============ 勝敗判定 ============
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

// ============ ターン開始処理 ============
export function applyTurnStart(state, side, generatorType) {
  const board = cloneBoard(state.board);
  const log = [...state.log];
  let hand = side === "blue" ? [...state.playerHand] : [...state.aiHand];
  let deck = side === "blue" ? [...state.playerDeck] : [...state.aiDeck];
  let cost = side === "blue" ? state.playerCost : state.aiCost;

  if (deck.length > 0 && hand.length < 10) hand.push(deck.shift());
  const gained = getGeneratorCost(generatorType || "water", state.turn);
  cost += gained;
  log.push(`${side === "blue" ? "あなた" : "相手"}コスト+${gained}`);

  // 相手側のコスト・手札・墓地を壊さず、効果の結果をそのまま引き継ぐ
  let ns = {
    ...state, board, log,
    ...(side === "blue"
      ? { playerHand: hand, playerDeck: deck, playerCost: cost }
      : { aiHand: hand, aiDeck: deck, aiCost: cost }),
  };

  const facilityUids = board[side].flat()
    .filter(u => u?.effect?.trigger === "turn_start").map(u => u.uid);
  for (const uid of facilityUids) {
    if (ns.gameOver) break;
    const found = findUnit(ns.board, uid);
    if (!found) continue;
    const u = found.unit;
    const ctx = {
      board: ns.board, side, col: found.col, idx: found.idx, selfUid: uid,
      hand: side === "blue" ? ns.playerHand : ns.aiHand,
      grave: side === "blue" ? ns.playerGrave : ns.aiGrave, log,
    };
    ns = applyAction(u.effect, resolveTargets(u.effect.target || "self", ctx), ctx, ns);
  }
  return { ...ns, log };
}

// ============ 召喚処理 ============
export function summonUnit(state, side, handIndex, col, insertIdx) {
  if (state.gameOver || col < 0 || col > 2) return state;
  const hand = side === "blue" ? [...state.playerHand] : [...state.aiHand];
  const card = hand[handIndex];
  if (!card || card.type === "spell" || card.type === "magic") return state;
  if (state.board[side][col].length >= 3) return state; // 列が満員なら召喚不可

  const cost = side === "blue" ? state.playerCost : state.aiCost;
  const finalCost = effectiveSummonCost(card, side, state);
  if (cost < finalCost) return state;

  const board = cloneBoard(state.board);
  const log = [...state.log];
  const unit = makeUnitFromCard(card);
  unit.summonedTurn = state.turn;
  const at = Math.max(0, Math.min(insertIdx ?? board[side][col].length, board[side][col].length));
  board[side][col].splice(at, 0, unit);
  hand.splice(handIndex, 1);
  log.push(`${card.name}を召喚`);

  // 支払い・手札消費を先に確定してから召喚時効果を適用し、結果を上書きしない
  const discountKey = side === "blue" ? "playerNextDiscount" : "aiNextDiscount";
  const discountUsed = state[discountKey]?.attrs?.includes(card.attr);
  let ns = {
    ...state, board, log,
    ...(side === "blue"
      ? { playerHand: hand, playerCost: cost - finalCost }
      : { aiHand: hand, aiCost: cost - finalCost }),
    ...(discountUsed ? { [discountKey]: null } : {}),
  };

  if (card.effect?.trigger === "on_summon") {
    const found = findUnit(ns.board, unit.uid);
    if (found) {
      const ctx = {
        board: ns.board, side, col: found.col, idx: found.idx, selfUid: unit.uid,
        hand: side === "blue" ? ns.playerHand : ns.aiHand,
        grave: side === "blue" ? ns.playerGrave : ns.aiGrave, log,
      };
      ns = applyAction(card.effect, resolveTargets(card.effect.target, ctx), ctx, ns);
    }
  }
  const vc = checkVictory(ns.board, state.turn);
  if (vc.over && !ns.gameOver) ns = { ...ns, gameOver: vc.winner };
  return { ...ns, log };
}

// ============ 攻撃処理 ============
export function attackUnit(state, side, atkCol, atkIdx, defCol, defIdx) {
  if (state.gameOver) return state;
  const enem = otherSide(side);
  const board = cloneBoard(state.board);
  const log = [...state.log];
  const attacker = board[side][atkCol]?.[atkIdx];
  const defender = board[enem][defCol]?.[defIdx];
  if (!attacker || !defender || attacker.acted || attacker.atk <= 0) return state;

  const dmg = attacker.atk + calcForgeBonus(side, atkCol, atkIdx, board) +
              calcFieldAtkBonus(attacker, side, board);
  attacker.acted = true;
  log.push(`${attacker.name}→${defender.name}に${dmg}ダメージ`);

  // ダメージ（破壊時効果・コア勝敗含む）を共通処理で解決
  let ns = applyAction(
    { action: "damage", amount: dmg },
    [{ side: enem, col: defCol, idx: defIdx, uid: defender.uid }],
    { board, side, col: atkCol, idx: atkIdx, selfUid: attacker.uid, log },
    { ...state, board, log },
  );

  // 機械属リンク: 隣接する機械ユニットの link_machine 効果だけが発動する
  if (attacker.attr === "machine" && !ns.gameOver) {
    const atkFound = findUnit(ns.board, attacker.uid);
    if (atkFound) {
      const adjUids = [[atkFound.col - 1, atkFound.idx], [atkFound.col + 1, atkFound.idx],
                       [atkFound.col, atkFound.idx - 1], [atkFound.col, atkFound.idx + 1]]
        .map(([c2, i2]) => ns.board[side][c2]?.[i2])
        .filter(u => u && u.attr === "machine" && u.effect?.trigger === "link_machine")
        .map(u => u.uid);
      for (const uid of adjUids) {
        const found = findUnit(ns.board, uid);
        if (!found || ns.gameOver) continue;
        const ctx = { board: ns.board, side, col: found.col, idx: found.idx, selfUid: uid, log };
        ns = applyAction(found.unit.effect, resolveTargets(found.unit.effect.target, ctx), ctx, ns);
      }
    }
  }

  // 攻撃時効果（攻撃者が生き残っている場合のみ）
  if (attacker.effect?.trigger === "on_attack" && !ns.gameOver) {
    const found = findUnit(ns.board, attacker.uid);
    if (found) {
      const ctx = {
        board: ns.board, side, col: found.col, idx: found.idx, selfUid: attacker.uid,
        log, damageDealt: dmg,
        hand: side === "blue" ? ns.playerHand : ns.aiHand,
        grave: side === "blue" ? ns.playerGrave : ns.aiGrave,
      };
      ns = applyAction(attacker.effect, resolveTargets(attacker.effect.target, ctx), ctx, ns);
    }
  }

  const vc = checkVictory(ns.board, state.turn);
  if (vc.over && !ns.gameOver) ns = { ...ns, gameOver: vc.winner };
  return { ...ns, log };
}

// ============ スペル/魔法発動 ============
export function activateCard(state, side, handIndex, targetInfo) {
  if (state.gameOver) return state;
  const hand = side === "blue" ? [...state.playerHand] : [...state.aiHand];
  const card = hand[handIndex];
  if (!card || (card.type !== "spell" && card.type !== "magic")) return state;
  const cost = side === "blue" ? state.playerCost : state.aiCost;
  if (cost < card.cost) return state;

  const board = cloneBoard(state.board);
  const log = [...state.log];
  const grave = side === "blue" ? [...(state.playerGrave || [])] : [...(state.aiGrave || [])];
  log.push(`${card.name}を使用`);

  // スペルは墓地へ、魔法は手札に残る。支払いと手札処理を先に確定する。
  if (card.type === "spell") {
    hand.splice(handIndex, 1);
    grave.push(card);
  }
  let ns = {
    ...state, board, log,
    ...(side === "blue"
      ? { playerHand: hand, playerCost: cost - card.cost, playerGrave: grave }
      : { aiHand: hand, aiCost: cost - card.cost, aiGrave: grave }),
  };

  const e = card.effect;
  if (e) {
    const ctx = {
      board: ns.board, side, col: targetInfo?.col, idx: targetInfo?.idx,
      hand, grave, log, selectedTarget: targetInfo,
    };
    let targets;
    if (targetInfo && e.target?.startsWith("select_")) {
      const t = ns.board[targetInfo.side]?.[targetInfo.col]?.[targetInfo.idx];
      targets = t ? [{ ...targetInfo, uid: t.uid }] : [];
    } else {
      targets = resolveTargets(e.target || "self", ctx);
    }
    ns = applyAction(e, targets, ctx, ns);
  }
  const vc = checkVictory(ns.board, state.turn);
  if (vc.over && !ns.gameOver) ns = { ...ns, gameOver: vc.winner };
  return { ...ns, log };
}

// ============ 場のユニットの起動効果（成長 / サンドゴーレム / 土龍） ============
export function activateUnitEffect(state, side, col, idx, targetInfo) {
  if (state.gameOver) return state;
  const board = cloneBoard(state.board);
  const log = [...state.log];
  const unit = board[side][col]?.[idx];
  if (!unit || unit.acted || unit.effect?.trigger !== "activate") return state;
  if (unit.effect.action === "growth" && unit.summonedTurn === state.turn) return state;

  unit.acted = true;
  let ns = { ...state, board, log };
  const ctx = {
    board: ns.board, side, col, idx, selfUid: unit.uid, log,
    hand: side === "blue" ? ns.playerHand : ns.aiHand,
    grave: side === "blue" ? ns.playerGrave : ns.aiGrave,
    selectedTarget: targetInfo,
  };
  let targets;
  if (targetInfo && unit.effect.target?.startsWith("select_")) {
    const t = ns.board[targetInfo.side]?.[targetInfo.col]?.[targetInfo.idx];
    targets = t ? [{ ...targetInfo, uid: t.uid }] : [];
  } else {
    targets = resolveTargets(unit.effect.target || "self", ctx);
  }
  ns = applyAction(unit.effect, targets, ctx, ns);
  if (ns.growthFailed) {
    // 条件カードが無ければ行動済みにしない
    const { growthFailed, ...rest } = ns;
    const found = findUnit(rest.board, unit.uid);
    if (found) found.unit.acted = false;
    ns = rest;
  }
  const vc = checkVictory(ns.board, state.turn);
  if (vc.over && !ns.gameOver) ns = { ...ns, gameOver: vc.winner };
  return { ...ns, log };
}
