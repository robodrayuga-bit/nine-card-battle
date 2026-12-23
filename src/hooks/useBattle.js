import { useState, useEffect } from 'react';
import { CORE_CARD, INITIAL_CARDS } from '../constants/cards.js';
import { MAX_TURNS } from '../constants/index.js';
import { makeUnitFromCard, shuffle } from '../engine/effects.js';
import { cloneBoard, buildDeck, checkVictory, applyTurnStart, summonUnit, attackUnit, activateCard, activateUnitEffect, getAttackTargets, getMovable, rowToCoord } from '../engine/battle.js';
import { runAITurn } from '../engine/ai.js';

function initBattle(mode, cardPool, deckCounts, playerGenerator) {
  const pDeck = buildDeck(cardPool, deckCounts);
  const aiCounts = {};
  cardPool.forEach(c => (aiCounts[c.id] = 2));
  const rDeck = buildDeck(cardPool, mode === "solo" ? deckCounts : aiCounts);
  const pHand = pDeck.splice(0, 4);
  const rHand = rDeck.splice(0, 4);
  const board = { blue: [[], [], []], red: [[], [], []] };
  const core = makeUnitFromCard(CORE_CARD);
  board.blue[1] = [{ ...core, uid: "core-blue" }];
  board.red[1]  = [{ ...makeUnitFromCard(CORE_CARD), uid: "core-red" }];

  let state = {
    board,
    playerDeck: pDeck, aiDeck: rDeck,
    playerHand: pHand, aiHand: rHand,
    playerCost: 0, aiCost: 0,
    playerGrave: [], aiGrave: [],
    turn: 1, active: "blue", firstPlayer: "blue",
    playerGenerator, aiGenerator: "water",
    playerNextDiscount: null, aiNextDiscount: null,
    mode, selectedUnit: null, selectedSpell: null,
    log: ["バトル開始！"], gameOver: null,
  };
  state = applyTurnStart(state, "blue", playerGenerator);
  return state;
}

export function useBattle(cardPool, deckCounts, playerGenerator) {
  const [battle, setBattle] = useState(null);
  const [screen, setScreen] = useState("lobby");
  const [confirmLeave, setConfirmLeave] = useState(false);

  // AI ターン
  useEffect(() => {
    if (battle?.mode === "pve" && battle.active === "red" && !battle.gameOver) {
      const t = setTimeout(() => {
        setBattle(prev => {
          if (!prev || prev.gameOver || prev.active !== "red") return prev;
          const result = runAITurn(prev);
          let ns = { ...prev, ...result };
          if (!result.gameOver) {
            // AI側の一時ATKアップはAIターン終了で切れる
            ns.board.red.forEach(col => col.forEach(u => {
              if (u?.atkTempUp) { u.atk -= u.atkTempUp; u.atkTempUp = 0; }
            }));
            ns.board.blue.forEach(col => col.forEach(u => u && (u.acted = false)));
            ns = { ...ns, active: "blue", turn: prev.turn + 1, selectedUnit: null, selectedSpell: null };
            ns = applyTurnStart(ns, "blue", prev.playerGenerator);
            ns.log = [...ns.log, `あなたのターン (Turn ${ns.turn})`];
          }
          return ns;
        });
      }, 800);
      return () => clearTimeout(t);
    }
  }, [battle?.active, battle?.turn]);

  function startBattle(mode) {
    setBattle(initBattle(mode, cardPool, deckCounts, playerGenerator));
    setScreen("battle");
    setConfirmLeave(false);
  }

  function requestBack() {
    if (battle && !battle.gameOver) { setConfirmLeave(true); return; }
    leaveToLobby();
  }
  function leaveToLobby() {
    setBattle(null); setScreen("lobby"); setConfirmLeave(false);
  }

  function endTurn(expectedActive) {
    setBattle(prev => {
      if (!prev || prev.gameOver) return prev;
      // 連打で相手のターンまで飛ばさない（クリック時点の手番と一致する場合のみ）
      if (expectedActive && prev.active !== expectedActive) return prev;
      const board = cloneBoard(prev.board);
      const next = prev.active === "blue" ? "red" : "blue";
      // 一時ATKアップは使った側のターン終了で切れる
      board[prev.active].forEach(col => col.forEach(u => {
        if (u?.atkTempUp) { u.atk -= u.atkTempUp; u.atkTempUp = 0; }
      }));
      // 25ターン目が終わったら判定（26ターン目を作らない）
      if (prev.turn >= MAX_TURNS) {
        const vc = checkVictory(board, MAX_TURNS + 1);
        return { ...prev, board, gameOver: vc.winner, selectedUnit: null, selectedSpell: null,
                 log: [...prev.log, vc.reason] };
      }
      board[next].forEach(col => col.forEach(u => u && (u.acted = false)));
      const vc = checkVictory(board, prev.turn);
      if (vc.over) return { ...prev, board, gameOver: vc.winner, log: [...prev.log, vc.reason] };
      let ns = { ...prev, board, active: next, turn: prev.turn + 1, selectedUnit: null, selectedSpell: null };
      ns = applyTurnStart(ns, next, next === "blue" ? prev.playerGenerator : prev.aiGenerator);
      if (!ns.gameOver) {
        ns.log = [...ns.log, `${next === "blue" ? "あなた" : "相手"}のターン (Turn ${ns.turn})`];
      }
      return ns;
    });
  }

  function handleCellClick(row, col) {
    setBattle(prev => {
      if (!prev || prev.gameOver) return prev;
      if (prev.mode === "pve" && prev.active === "red") return prev;
      const { side, idx } = rowToCoord(row);
      const { active, selectedUnit, selectedSpell } = prev;
      const enem = active === "blue" ? "red" : "blue";
      const turn1block = prev.turn === 1 && active === prev.firstPlayer;

      // スペル対象指定中
      if (selectedSpell) {
        const { handIndex, card, unitCol, unitIdx } = selectedSpell;
        const unit = prev.board[side][col][idx];
        if (!unit) return { ...prev, selectedSpell: null };
        const tType = card.targetType;
        if (tType === "enemy" && side !== enem) return prev;
        if (tType === "enemy_noncore" && (side !== enem || unit.isCore)) return prev;
        if (tType === "ally" && side !== active) return prev;
        if (tType === "ally_wall" && (side !== active || unit.attr !== "wall")) return prev;
        const ns = unitCol != null
          ? activateUnitEffect(prev, active, unitCol, unitIdx, { side, col, idx })
          : activateCard(prev, active, handIndex, { side, col, idx });
        return { ...ns, selectedSpell: null, selectedUnit: null };
      }

      if (selectedUnit) {
        const su = selectedUnit;
        const attacker = prev.board[active][su.col]?.[su.idx];
        if (!attacker) return { ...prev, selectedUnit: null };

        // 攻撃
        if (side === enem) {
          const valid = getAttackTargets(active, su.col, su.idx, attacker, prev.board);
          if (valid.some(t => t.col === col && t.idx === idx)) {
            const ns = attackUnit(prev, active, su.col, su.idx, col, idx);
            return { ...ns, selectedUnit: null };
          }
          return { ...prev, selectedUnit: null };
        }

        // 移動
        if (side === active) {
          const movable = getMovable(active, su.col, su.idx, prev.board);
          if (movable.some(m => m.col === col && m.idx === idx)) {
            const board = cloneBoard(prev.board);
            const unit = board[active][su.col].splice(su.idx, 1)[0];
            unit.acted = true;
            board[active][col].splice(idx, 0, unit);
            return { ...prev, board, selectedUnit: null, log: [...prev.log, `${unit.name}が移動した`] };
          }
          // 自分自身をタップ: 起動効果（成長 / サンドゴーレム / 土龍）
          const u = prev.board[side][col][idx];
          if (col === su.col && idx === su.idx && u?.effect?.trigger === "activate" && !u.acted) {
            if ((u.effect.target || "").startsWith("select_")) {
              return { ...prev, selectedSpell: { handIndex: -1, card: u, unitCol: col, unitIdx: idx } };
            }
            const ns = activateUnitEffect(prev, active, col, idx, null);
            return { ...ns, selectedUnit: null };
          }
          // 別ユニット選択
          if (u && !u.acted && !turn1block) return { ...prev, selectedUnit: { col, idx } };
          return { ...prev, selectedUnit: null };
        }
        return { ...prev, selectedUnit: null };
      }

      // 新規選択
      if (side === active && !turn1block) {
        const u = prev.board[side][col][idx];
        if (u && !u.acted) return { ...prev, selectedUnit: { col, idx } };
      }
      return prev;
    });
  }

  function handleSummon(handIndex, row, col) {
    setBattle(prev => {
      if (!prev || prev.gameOver) return prev;
      if (prev.mode === "pve" && prev.active === "red") return prev;
      const { active } = prev;
      const { side, idx } = rowToCoord(row);
      if (side !== active) return prev;
      const hand = active === "blue" ? prev.playerHand : prev.aiHand;
      const card = hand[handIndex];
      if (!card) return prev;
      // スペル・魔法はタップで発動
      if (card.type === "spell" || card.type === "magic") {
        if (card.targetType === "none" || !card.targetType) {
          return activateCard(prev, active, handIndex, null);
        }
        return { ...prev, selectedSpell: { handIndex, card } };
      }
      return summonUnit(prev, active, handIndex, col, idx);
    });
  }

  return {
    battle, screen, confirmLeave,
    startBattle, requestBack, leaveToLobby, endTurn,
    handleCellClick, handleSummon,
    setScreen, setConfirmLeave,setBattle,
  };
}