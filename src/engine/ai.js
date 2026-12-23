import { getAttackTargets, summonUnit, attackUnit, activateCard, activateUnitEffect, checkVictory } from './battle.js';
import { effectiveSummonCost } from './effects.js';
import { TYPES } from '../constants/index.js';

// AIもプレイヤーと同じエンジン処理を通すことで、召喚時/攻撃時/破壊時/リンク効果や
// コスト軽減が正しく適用されるようにする。
export function runAITurn(state) {
  let s = { ...state, log: [...state.log] };
  const side = "red";
  const enem = "blue";

  // ── スペル/魔法（魔法は1ターンに各1回まで） ──
  const usedMagic = new Set();
  let castProgress = true;
  while (castProgress && !s.gameOver) {
    castProgress = false;
    for (let i = 0; i < s.aiHand.length; i++) {
      const card = s.aiHand[i];
      if (card.type !== TYPES.SPELL && card.type !== TYPES.MAGIC) continue;
      if (card.cost > s.aiCost || !card.effect) continue;
      if (card.type === TYPES.MAGIC && usedMagic.has(card.id)) continue;

      let target = null;
      const tType = card.targetType || "none";
      if (tType === "enemy" || tType === "enemy_noncore") {
        // コア優先（enemy_noncore は除く）、なければ前列の敵
        outer: for (let c = 0; c < 3; c++) {
          for (let idx = 0; idx < s.board[enem][c].length; idx++) {
            const u = s.board[enem][c][idx];
            if (u && (tType === "enemy" || !u.isCore)) { target = { side: enem, col: c, idx }; break outer; }
          }
        }
        if (!target) continue;
      } else if (tType === "ally") {
        // 回復/強化は最もHPの減った味方、なければATK最大の味方
        let best = null;
        s.board[side].forEach((colArr, c) => colArr.forEach((u, idx) => {
          if (!u || u.isCore) return;
          const score = card.effect.action === "heal" ? (u.maxHp - u.hp) : u.atk;
          if (score > 0 && (!best || score > best.score)) best = { side, col: c, idx, score };
        }));
        if (!best) continue;
        target = best;
      } else if (tType !== "none") {
        continue;
      }
      // 爆炎は敵前列に誰もいなければ温存
      if (card.effect.target === "all_enemy_front" &&
          !s.board[enem].some(colArr => colArr[0])) continue;

      const before = s;
      s = activateCard(s, side, i, target);
      if (s !== before) {
        if (card.type === TYPES.MAGIC) usedMagic.add(card.id);
        castProgress = true;
        break;
      }
    }
  }

  // ── 召喚（コスト軽減込みで払えるものを列に空きがある限り） ──
  let progress = true;
  while (progress && !s.gameOver) {
    progress = false;
    for (let i = 0; i < s.aiHand.length; i++) {
      const card = s.aiHand[i];
      if (card.type === TYPES.SPELL || card.type === TYPES.MAGIC) continue;
      if (effectiveSummonCost(card, side, s) > s.aiCost) continue;
      for (const c of [0, 1, 2].sort((a, b) => s.board[side][a].length - s.board[side][b].length)) {
        if (s.board[side][c].length < 3) {
          const before = s;
          s = summonUnit(s, side, i, c, s.board[side][c].length);
          if (s !== before) { progress = true; break; }
        }
      }
      if (progress) break;
    }
  }

  // ── 起動効果（成長・土龍など対象選択が不要なもの） ──
  for (let c = 0; c < 3 && !s.gameOver; c++) {
    for (let idx = 0; idx < s.board[side][c].length; idx++) {
      const u = s.board[side][c][idx];
      if (u?.effect?.trigger === "activate" && !u.acted &&
          !(u.effect.target || "").startsWith("select_")) {
        s = activateUnitEffect(s, side, c, idx, null);
      }
    }
  }

  // ── 攻撃 ──
  outer: for (let c = 0; c < 3; c++) {
    for (let idx = 0; idx < s.board[side][c].length; idx++) {
      if (s.gameOver) break outer;
      const unit = s.board[side][c][idx];
      if (!unit || unit.atk <= 0 || unit.acted) continue;
      const valid = getAttackTargets(side, c, idx, unit, s.board);
      if (valid.length === 0) continue;
      const target = valid.find(t => s.board[enem][t.col][t.idx]?.isCore) || valid[0];
      s = attackUnit(s, side, c, idx, target.col, target.idx);
      // 攻撃で列が詰まった場合に備え、同じ位置を再確認する
      idx--;
    }
  }

  const vc = checkVictory(s.board, s.turn);
  if (vc.over && !s.gameOver) s = { ...s, gameOver: vc.winner, log: [...s.log, vc.reason] };

  return {
    board: s.board,
    playerDeck: s.playerDeck, aiDeck: s.aiDeck,
    playerHand: s.playerHand, aiHand: s.aiHand,
    playerCost: s.playerCost, aiCost: s.aiCost,
    playerGrave: s.playerGrave, aiGrave: s.aiGrave,
    playerNextDiscount: s.playerNextDiscount ?? null,
    aiNextDiscount: s.aiNextDiscount ?? null,
    log: s.log, gameOver: s.gameOver || null,
  };
}
