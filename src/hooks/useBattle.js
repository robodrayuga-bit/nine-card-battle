import { useState, useEffect } from 'react';
import { CORE_CARD } from '../constants/cards.js';
import { MAX_TURNS } from '../constants/index.js';
import { makeUnitFromCard, unitToCard, resolveTargets, applyAction } from '../engine/effects.js';
import { applyConditionals } from '../engine/conditionals.js';
import { canOverclock, canUseActive, skillReady } from '../engine/skills.js';
import { cloneBoard, buildDeck, checkVictory, applyTurnStart,
         summonUnit, attackUnit, activateCard,
         getAttackTargets, getMovable, rowToCoord } from '../engine/battle.js';
import { runAITurn } from '../engine/ai.js';

// 対象指定スペルの有効対象判定（ドロップ時・タップ時で共通）
function isValidSpellTarget(card, active, side, unit) {
  if (!unit) return false;
  const ally = side === active;
  switch (card.targetType) {
    case "enemy":         return !ally;
    case "enemy_noncore": return !ally && !unit.isCore;
    case "ally":          return ally;
    case "ally_wall":     return ally && unit.attr === "wall";
    case "ally_machine":  return ally && unit.attr === "machine";
    default:              return false;
  }
}

// 場の能力（サンドゴーレム: 壁と位置を入れ替え）を持つか。「入替」ボタンで使う
const hasAbility = u => u?.effect?.trigger === "activate" && u?.effect?.action === "swap_self";

const findSkin = (deckSkins, ownedSkins, key) => {
  const id = deckSkins?.[key];
  return id ? (ownedSkins || []).find(s => s.instanceId === id) || null : null;
};

// フェーズは「召喚 → 行動（移動・攻撃）」の2段階。戻れない
const PHASE_ORDER = ["summon", "action"];
const CLEAR_SEL = { selectedUnit: null, selectedSpell: null, selectedGrowth: null, selectedAbility: null };

// ターン開始時: 手番側のスキル使用済みを解除
const resetSkills = (state, side) => {
  state.board[side].forEach(col => col.forEach(u => { if (u) u.abilityUsed = false; }));
  return state;
};

// スキル発動（オーバークロック / 能動スキル）
function runSkill(prev, col, idx) {
  const active = prev.active;
  const board = cloneBoard(prev.board);
  const u = board[active][col]?.[idx];
  if (!u) return prev;
  const log = [...prev.log];

  // オーバークロック: 追加行動を得る（そのターン終了時に破壊）
  if (canOverclock(u)) {
    u.acted = false; u.stunned = false; u.actCount = 0; u.moved = false;
    u.rotateDeg = 0; u.overclocked = true;
    log.push(`${u.name}がオーバークロック`);
    const ns = { ...prev, board, log, ...CLEAR_SEL };
    applyConditionals(ns, active);
    return ns;
  }

  // 能動スキル（1ターン1回。consumesAction が false でなければ行動を消費）
  if (canUseActive(u)) {
    const e = u.effect;
    log.push(`${u.name}がスキルを発動`);
    const ctx = { board, side: active, col, idx, log };
    let ns = applyAction(e, resolveTargets(e.target || "self", ctx), ctx, { ...prev, board, log });
    const me = ns.board[active].flat().find(x => x.uid === u.uid);
    if (me) {
      me.abilityUsed = true;
      if (e.consumesAction !== false) {
        me.acted = true;
        me.rotateDeg = (me.rotateDeg || 0) - 90;
      }
    }
    const vc = checkVictory(ns.board, prev.turn);
    if (vc.over && !ns.gameOver) ns = { ...ns, gameOver: vc.winner };
    applyConditionals(ns, active);
    return { ...ns, ...CLEAR_SEL };
  }
  return prev;
}

function initBattle(mode, cardPool, deckCounts, playerGenerator, deckSkins, ownedSkins, deckName, myOverlays) {
  const name = deckName || "noname";
  const pDeck = buildDeck(cardPool, deckCounts);
  const rDeck = buildDeck(cardPool, deckCounts);

  const idx = {};
  pDeck.forEach(card => {
    const i = idx[card.id] || 0;
    idx[card.id] = i + 1;
    card.skin = findSkin(deckSkins, ownedSkins, `${name}-${card.id}-${i}`);
  });

  const pHand = pDeck.splice(0, 4);
  const rHand = rDeck.splice(0, 4);

  const board = { blue: [[], [], []], red: [[], [], []] };
  board.blue[1] = [{ ...makeUnitFromCard(CORE_CARD), uid: "core-blue", atk: 0 }];
  board.red[1]  = [{ ...makeUnitFromCard(CORE_CARD), uid: "core-red",  atk: 0 }];
  const coreSkin = findSkin(deckSkins, ownedSkins, `${name}-core-0`);
  if (coreSkin) board.blue[1][0].skin = coreSkin;

  const state = {
    board,
    playerDeck: pDeck, aiDeck: rDeck,
    playerHand: pHand, aiHand: rHand,
    playerCost: 0, aiCost: 0,
    playerGrave: [], aiGrave: [],
    turn: 1, active: "blue", firstPlayer: "blue",
    playerGenerator, aiGenerator: "water",
    mode, phase: "summon",
    // オリジナル設定: 自分は青。1人回しは両側同じデッキなので両方に適用、AI戦は相手なし
    overlays: { blue: myOverlays || {}, red: mode === "solo" ? (myOverlays || {}) : {} },
    ...CLEAR_SEL,
    log: ["バトル開始！"], gameOver: null,
  };
  return applyTurnStart(state, "blue", playerGenerator);
}

export function useBattle(cardPool, deckCounts, playerGenerator, onAction, deckSkins, ownedSkins, deckName, myOverlays) {
  const [battle, setBattle] = useState(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const push = () => setTimeout(() => onAction?.(), 50);

  // ===== AIターン =====
  useEffect(() => {
    if (battle?.mode === "pve" && battle.active === "red" && !battle.gameOver) {
      const t = setTimeout(() => {
        setBattle(prev => {
          if (!prev || prev.gameOver || prev.active !== "red") return prev;
          const result = runAITurn(prev);
          let ns = { ...prev, ...result };
          if (!result.gameOver) {
            const board = cloneBoard(ns.board);
            // AI側の一時ATKアップはAIターン終了で切れる
            board.red.forEach(col => col.forEach(u => {
              if (u?.atkTempUp) { u.atk -= u.atkTempUp; u.atkTempUp = 0; }
            }));
            // 最終ターンが終わったら判定（次のターンを作らない）
            if (prev.turn >= MAX_TURNS) {
              const vc = checkVictory(board, MAX_TURNS + 1);
              return { ...ns, board, ...CLEAR_SEL, gameOver: vc.winner,
                       log: [...ns.log, vc.reason] };
            }
            ns = { ...ns, board, active: "blue", turn: prev.turn + 1, ...CLEAR_SEL };
            ns = applyTurnStart(ns, "blue", prev.playerGenerator);
            resetSkills(ns, "blue");
            const vc = checkVictory(ns.board, ns.turn);
            if (vc.over) {
              ns = { ...ns, gameOver: vc.winner, log: [...ns.log, vc.reason] };
            } else {
              ns.log = [...ns.log, `あなたのターン (Turn ${ns.turn})`];
            }
          }
          return ns;
        });
      }, 800);
      return () => clearTimeout(t);
    }
  }, [battle?.active, battle?.turn]);

  function startBattle(mode) {
    setConfirmLeave(false);
    setBattle(initBattle(mode, cardPool, deckCounts, playerGenerator, deckSkins, ownedSkins, deckName, myOverlays));
  }

  function requestBack() {
    if (battle && !battle.gameOver) { setConfirmLeave(true); return; }
    leaveToLobby();
  }

  function leaveToLobby() {
    setBattle(null);
    setConfirmLeave(false);
  }

  // ===== フェーズ進行（戻れない） =====
  function nextPhase(expectedActive, expectedPhase) {
    setBattle(prev => {
      if (!prev || prev.gameOver) return prev;
      // 連打・ターン終了直後の古いクリックで相手のフェーズを進めない
      if (expectedActive && prev.active !== expectedActive) return prev;
      if (expectedPhase && (prev.phase || "summon") !== expectedPhase) return prev;
      const i = PHASE_ORDER.indexOf(prev.phase || "summon");
      if (i < 0 || i >= PHASE_ORDER.length - 1) return prev;
      return { ...prev, phase: PHASE_ORDER[i + 1], ...CLEAR_SEL };
    });
    push();
  }

  // ===== ターン終了 =====
  function endTurn(expectedActive) {
    setBattle(prev => {
      if (!prev || prev.gameOver) return prev;
      // 連打で相手のターンまで飛ばさない（クリック時点の手番と一致する場合のみ）
      if (expectedActive && prev.active !== expectedActive) return prev;
      const board = cloneBoard(prev.board);
      const cur = prev.active;
      const next = cur === "blue" ? "red" : "blue";
      const gk = cur === "blue" ? "playerGrave" : "aiGrave";
      const grave = [...(prev[gk] || [])];
      const log = [...prev.log];

      // 手番側: 一時ATK解除 / オーバークロック持ちを破壊
      board[cur].forEach(col => {
        for (let i = col.length - 1; i >= 0; i--) {
          const u = col[i];
          if (!u) continue;
          if (u.atkTempUp) { u.atk -= u.atkTempUp; u.atkTempUp = 0; }
          if (u.overclocked) {
            grave.push(unitToCard(col.splice(i, 1)[0]));
            log.push(`${u.name}はオーバークロックで破壊された`);
          }
        }
      });

      // 25ターン目が終わったら判定（26ターン目を作らない）
      if (prev.turn >= MAX_TURNS) {
        const vc = checkVictory(board, MAX_TURNS + 1);
        return { ...prev, board, [gk]: grave, ...CLEAR_SEL, gameOver: vc.winner,
                 log: [...log, vc.reason] };
      }

      const vc = checkVictory(board, prev.turn);
      if (vc.over) return { ...prev, board, [gk]: grave, gameOver: vc.winner, log: [...log, vc.reason] };

      let ns = { ...prev, board, [gk]: grave, log, active: next, turn: prev.turn + 1, ...CLEAR_SEL };
      ns = applyTurnStart(ns, next, next === "blue" ? prev.playerGenerator : prev.aiGenerator);
      resetSkills(ns, next);
      // ターン開始時の施設効果でコアが落ちた場合も決着させる
      const vc2 = checkVictory(ns.board, ns.turn);
      if (vc2.over) {
        ns = { ...ns, gameOver: vc2.winner, log: [...ns.log, vc2.reason] };
      } else {
        ns.log = [...ns.log, `${next === "blue" ? "あなた" : "相手"}のターン (Turn ${ns.turn})`];
      }
      return ns;
    });
    push();
  }

  // ===== 場の能力の発動準備（サンドゴーレム: 「入替」ボタン） =====
  function handleAbility() {
    setBattle(prev => {
      if (!prev || prev.gameOver || !prev.selectedUnit) return prev;
      if (prev.mode === "pve" && prev.active === "red") return prev;
      const { col, idx } = prev.selectedUnit;
      const u = prev.board[prev.active]?.[col]?.[idx];
      if (!hasAbility(u)) return prev;
      return { ...prev, ...CLEAR_SEL, selectedAbility: { col, idx } };
    });
  }

  // ===== セルタップ =====
  function handleCellClick(row, col, extra) {
    setBattle(prev => {
      if (!prev || prev.gameOver) return prev;
      if (prev.mode === "pve" && prev.active === "red") return prev;

      // 盤面外タップ: 全選択キャンセル（extra.spell は対象選択状態へ）
      if (row === -1) {
        if (extra?.spell) {
          return { ...prev, ...CLEAR_SEL, selectedSpell: { handIndex: extra.handIndex, card: extra.card } };
        }
        return { ...prev, ...CLEAR_SEL };
      }

      const phase = prev.phase || "summon";
      const { side, idx } = rowToCoord(row);
      const { active, selectedUnit, selectedSpell, selectedGrowth, selectedAbility } = prev;
      const enem = active === "blue" ? "red" : "blue";
      const turn1block = prev.turn === 1 && active === prev.firstPlayer;
      const tapped = prev.board[side]?.[col]?.[idx];

      // 場の能力: 入れ替える壁を選択中
      if (selectedAbility) {
        const same = selectedAbility.col === col && selectedAbility.idx === idx;
        if (side === active && tapped?.attr === "wall" && !same) {
          const board = cloneBoard(prev.board);
          const a = board[active][selectedAbility.col][selectedAbility.idx];
          const b = board[active][col][idx];
          if (a && b) {
            board[active][selectedAbility.col][selectedAbility.idx] = b;
            board[active][col][idx] = a;
            const ns = { ...prev, board, ...CLEAR_SEL, log: [...prev.log, `${a.name}が${b.name}と位置を入れ替えた`] };
            applyConditionals(ns, active);
            push();
            return ns;
          }
        }
        return { ...prev, ...CLEAR_SEL };
      }

      // スペル対象指定中（手番側＝ゲストなら red の手札から発動する）
      if (selectedSpell) {
        const { handIndex, card } = selectedSpell;
        if (!isValidSpellTarget(card, active, side, tapped)) return { ...prev, selectedSpell: null };
        // 選択後に手札がずれていても、選んだカード自体を発動する
        const hand = active === "blue" ? prev.playerHand : prev.aiHand;
        const hi = card?._k ? hand.findIndex(c => c._k === card._k) : handIndex;
        if (hi < 0 || !hand[hi]) return { ...prev, selectedSpell: null };
        const ns = activateCard(prev, active, hi, { side, col, idx });
        if (ns === prev) return { ...prev, selectedSpell: null }; // コスト不足など
        push();
        return { ...ns, ...CLEAR_SEL };
      }

      // 選択できるか: 行動フェーズで未行動 / 場の能力持ち / スキル発動できる状態
      const canSelect = u => !!u && (
        (!u.acted && !u.stunned && phase !== "summon" && !turn1block) || hasAbility(u) || skillReady(u)
      );

      // ユニット選択中
      if (selectedUnit) {
        const su = selectedUnit;
        const attacker = prev.board[active][su.col]?.[su.idx];
        if (!attacker) return { ...prev, selectedUnit: null };

        // 選択中の自身をもう一度タップ: スキル発動（使えなければ選択解除）
        if (side === active && su.col === col && su.idx === idx) {
          if (skillReady(attacker)) {
            push();
            return runSkill(prev, col, idx);
          }
          return { ...prev, selectedUnit: null };
        }

        const canAct = phase === "action" && !turn1block && !attacker.acted && !attacker.stunned;

        // 攻撃（行動フェーズ）
        if (side === enem) {
          if (canAct) {
            const valid = getAttackTargets(active, su.col, su.idx, attacker, prev.board);
            if (valid.some(t => t.col === col && t.idx === idx)) {
              const ns = attackUnit(prev, active, su.col, su.idx, col, idx);
              push();
              return { ...ns, selectedUnit: null };
            }
          }
          return { ...prev, selectedUnit: null };
        }

        if (side === active) {
          // 移動（行動フェーズ・1回のみ）
          if (canAct && !attacker.moved) {
            const movable = getMovable(active, su.col, su.idx, prev.board);
            if (movable.some(m => m.col === col && m.idx === idx)) {
              const board = cloneBoard(prev.board);
              const unit = board[active][su.col].splice(su.idx, 1)[0];
              unit.moved = true;
              // 速攻持ちは移動しても回転・行動済みにならない
              if (!unit.tags?.includes("速攻")) {
                unit.acted = true;
                unit.rotateDeg = (unit.rotateDeg || 0) - 90;
              }
              board[active][col].splice(Math.min(idx, board[active][col].length), 0, unit);
              const ns = { ...prev, board, selectedUnit: null, log: [...prev.log, `${unit.name}が移動した`] };
              applyConditionals(ns, active);
              push();
              return ns;
            }
          }
          // 別ユニットに選択切替
          if (canSelect(tapped)) return { ...prev, selectedUnit: { col, idx } };
        }
        return { ...prev, selectedUnit: null };
      }

      // 成長（召喚フェーズのみ）
      const growthOk = side === active && tapped?.effect?.action === "growth"
        && !tapped.acted && tapped.summonedTurn !== prev.turn && phase === "summon";
      if (growthOk) return { ...prev, ...CLEAR_SEL, selectedGrowth: { col, idx, unit: tapped } };
      if (selectedGrowth) return { ...prev, selectedGrowth: null };

      // 新規選択
      if (side === active && canSelect(tapped)) return { ...prev, selectedUnit: { col, idx } };

      return prev;
    });
  }

  // ===== 成長: 手札から選んで召喚 =====
  function handleGrowthSelect(handIndex) {
    setBattle(prev => {
      if (!prev || prev.gameOver || !prev.selectedGrowth) return prev;
      if (prev.mode === "pve" && prev.active === "red") return prev;
      if ((prev.phase || "summon") !== "summon") return prev;
      const { active, selectedGrowth } = prev;
      const { col, unit: gu } = selectedGrowth;
      const hk = active === "blue" ? "playerHand" : "aiHand";
      const gk = active === "blue" ? "playerGrave" : "aiGrave";
      const hand = [...prev[hk]];
      const grave = [...(prev[gk] || [])];
      const board = cloneBoard(prev.board);
      const log = [...prev.log];

      const card = hand[handIndex];
      if (!card) return prev;
      // 成長先は場に出るカードのみ（スペル/魔法には成長できない）
      if (card.type === "spell" || card.type === "magic") return prev;
      const e = gu.effect;
      const attrs = Array.isArray(e.filter?.attr) ? e.filter.attr : [e.filter?.attr];
      if (!attrs.includes(card.attr) || card.cost > (e.maxCost ?? 99)) return prev;

      const gi = board[active][col].findIndex(u => u.uid === gu.uid);
      if (gi === -1) return prev;
      // 選択後に状態が変わっていたら成長させない
      // （同ターンに出た/成長したユニットはそのターン再成長できない）
      const cur = board[active][col][gi];
      if (cur.effect?.action !== "growth" || cur.acted || cur.summonedTurn === prev.turn) {
        return { ...prev, selectedGrowth: null };
      }
      grave.push(unitToCard(board[active][col].splice(gi, 1)[0]));

      const nu = makeUnitFromCard(card);
      nu.summonedTurn = prev.turn;
      if (!nu.tags?.includes("先制")) { nu.rotateDeg = -90; nu.acted = true; }
      board[active][col].splice(Math.min(gi, board[active][col].length), 0, nu);
      hand.splice(handIndex, 1);
      log.push(`${gu.name}が成長→${card.name}召喚`);

      const ns = { ...prev, board, log, [hk]: hand, [gk]: grave, ...CLEAR_SEL };
      applyConditionals(ns, active);
      push();
      return ns;
    });
  }

  // ===== 召喚・スペル発動（手札からのドロップ） =====
  function handleSummon(handIndex, row, col) {
    setBattle(prev => {
      if (!prev || prev.gameOver) return prev;
      if (prev.mode === "pve" && prev.active === "red") return prev;
      const { active } = prev;
      const hand = active === "blue" ? prev.playerHand : prev.aiHand;
      const card = hand[handIndex];
      if (!card) return prev;
      const isSpell = card.type === "spell" || card.type === "magic";
      // 成功したら古い選択（座標・手札index）を残さない。失敗時は送信もしない
      const done = ns => {
        if (ns === prev) return prev;
        push();
        return { ...ns, ...CLEAR_SEL };
      };

      // スペル・魔法はいつでも（盤面へのドロップで使用）
      if (isSpell) {
        if (!card.targetType || card.targetType === "none") {
          return done(activateCard(prev, active, handIndex, null));
        }
        if (row >= 0) {
          const { side, idx } = rowToCoord(row);
          const target = prev.board[side]?.[col]?.[idx];
          if (isValidSpellTarget(card, active, side, target)) {
            return done(activateCard(prev, active, handIndex, { side, col, idx }));
          }
        }
        return { ...prev, ...CLEAR_SEL, selectedSpell: { handIndex, card } };
      }

      // ユニット・施設は召喚フェーズのみ
      if ((prev.phase || "summon") !== "summon") return prev;
      if (row < 0) return prev;
      const { side, idx } = rowToCoord(row);
      if (side !== active) return prev;
      const len = prev.board[active][col].length;
      if (len >= 3) return prev;
      // ユニットは最後尾、施設はどこでも
      const insertIdx = card.type === "facility" ? Math.min(idx, len) : len;
      return done(summonUnit(prev, active, handIndex, col, insertIdx));
    });
  }

  return {
    battle, confirmLeave,
    startBattle, requestBack, leaveToLobby, endTurn, nextPhase,
    handleCellClick, handleSummon, handleGrowthSelect, handleAbility,
    setConfirmLeave, setBattle,
  };
}
