import { useState, useEffect, useRef } from 'react';
import { INITIAL_CARDS } from './constants/cards.js';
import { useBattle } from './hooks/useBattle.js';
import { usePVP } from './hooks/usePVP.js';
import { LobbyScreen } from './screens/LobbyScreen.jsx';
import { BattleScreen } from './screens/BattleScreen.jsx';
import { DeckScreen } from './screens/DeckScreen.jsx';
import { DexScreen } from './screens/DexScreen.jsx';
import { makeUnitFromCard } from './engine/effects.js';
import { buildDeck } from './engine/battle.js';
import { CORE_CARD } from './constants/cards.js';
import { getGeneratorCost } from './constants/index.js';

function buildInitialBattleState(cardPool, deckCounts, playerGenerator) {
  const pDeck = buildDeck(cardPool, deckCounts);
  const aiCounts = {};
  cardPool.forEach(c => (aiCounts[c.id] = 2));
  const rDeck = buildDeck(cardPool, aiCounts);
  const pHand = pDeck.splice(0, 4);
  const rHand = rDeck.splice(0, 4);
  const board = { blue: [[], [], []], red: [[], [], []] };
  board.blue[1] = [{ ...makeUnitFromCard(CORE_CARD), uid: "core-blue" }];
  board.red[1]  = [{ ...makeUnitFromCard(CORE_CARD), uid: "core-red" }];
  const gained = getGeneratorCost(playerGenerator, 1);
  return {
    board,
    playerDeck: pDeck, aiDeck: rDeck,
    playerHand: pHand, aiHand: rHand,
    playerCost: gained, aiCost: 0,
    playerGrave: [], aiGrave: [],
    turn: 1, active: "blue", firstPlayer: "blue",
    playerGenerator, aiGenerator: "water",
    playerNextDiscount: null, aiNextDiscount: null, guestSetup: false,
    mode: "pvp", selectedUnit: null, selectedSpell: null,
    log: ["バトル開始！"], gameOver: null,
  };
}

export default function App() {
  const [cardPool, setCardPool] = useState(INITIAL_CARDS);
  const [deckCounts, setDeckCounts] = useState(() => {
    // 初期デッキは上限どおり30枚（基本カード各1枚）
    const o = {};
    INITIAL_CARDS.forEach(c => (o[c.id] = 0));
    [...INITIAL_CARDS.slice(0, 28).map(c => c.id), 34, 36].forEach(id => (o[id] = 1));
    return o;
  });
  const [playerGenerator, setPlayerGenerator] = useState("water");
  const [cardImages, setCardImages] = useState({});
  const [screen, setScreen] = useState("lobby");

  const deckTotal = Object.values(deckCounts).reduce((a, b) => a + b, 0);

  const {
    battle, confirmLeave,
    startBattle, requestBack, leaveToLobby, endTurn,
    handleCellClick, handleSummon,
    setConfirmLeave, setBattle,
  } = useBattle(cardPool, deckCounts, playerGenerator);

  const lastSyncedRef = useRef(null);
  const stripSelection = st => st && ({ ...st, selectedUnit: null, selectedSpell: null });
  const stateHash = st => { try { return JSON.stringify(stripSelection(st)); } catch { return null; } };

  function handlePVPStateUpdate(newState) {
    if (newState) {
      lastSyncedRef.current = stateHash(newState); // 受信した状態は送信し返さない
      setBattle(newState);
      setScreen(s => (s === "battle" ? s : "battle"));
    }
  }

  const {
    roomId, inputRoomId, setInputRoomId,
    pvpRole, pvpStatus, error,
    createRoom, joinRoom, pushState, leaveRoom,
  } = usePVP(handlePVPStateUpdate);

  // ホスト側: pvpStatusがplayingになったらバトル画面へ
  useEffect(() => {
    if (pvpStatus === "playing") setScreen("battle");
  }, [pvpStatus]);

  // PVP同期: 自分の手番中の変更と決着（gameOver）を相手へ送る。
  // ターン終了だけでなく、コア破壊や判定勝ちもその場で伝わる。
  useEffect(() => {
    if (!battle || battle.mode !== "pvp" || !pvpRole) return;
    const myColor = pvpRole === "host" ? "blue" : "red";
    const hash = stateHash(battle);
    if (!hash || hash === lastSyncedRef.current) return;
    if (battle.active !== myColor && !battle.gameOver) return;
    lastSyncedRef.current = hash;
    pushState(stripSelection(battle)).then(ok => {
      if (!ok && lastSyncedRef.current === hash) lastSyncedRef.current = null;
    });
  }, [battle, pvpRole]);

  async function handleCreateRoom() {
    if (deckTotal === 0) return;
    const initialState = buildInitialBattleState(cardPool, deckCounts, playerGenerator);
    const id = await createRoom(initialState);
    if (id) {
      lastSyncedRef.current = stateHash(initialState);
      setBattle(initialState);
    }
  }

  async function handleJoinRoom(id) {
    if (deckTotal === 0) return;
    // ゲスト自身のデッキと発電機を red 側に反映してから入室する
    const buildGuestState = state => {
      const rDeck = buildDeck(cardPool, deckCounts);
      const rHand = rDeck.splice(0, 4);
      return {
        ...state,
        aiDeck: rDeck, aiHand: rHand, aiCost: 0, aiGrave: [],
        aiGenerator: playerGenerator, aiNextDiscount: null,
        guestSetup: true, firstPlayer: "blue",
      };
    };
    const state = await joinRoom(id, buildGuestState);
    if (state) {
      lastSyncedRef.current = stateHash(state);
      setBattle({ ...state, firstPlayer: "blue" });
      setScreen("battle");
    }
  }

  function handleRequestBack() {
    if (battle && !battle.gameOver) { requestBack(); return; } // 確認モーダルを出す
    handleLeaveToLobby();
  }

  function handleLeaveToLobby() {
    if (battle?.mode === "pvp") leaveRoom();
    leaveToLobby();
    setScreen("lobby");
  }

  function incCount(id) {
    setDeckCounts(p => {
      const total = Object.values(p).reduce((a, b) => a + b, 0);
      return total < 30 ? { ...p, [id]: (p[id] || 0) + 1 } : p;
    });
  }
  function decCount(id) {
    setDeckCounts(p => ({ ...p, [id]: Math.max(0, (p[id] || 0) - 1) }));
  }
  function addCard(data) {
    const id = Math.max(0, ...cardPool.map(c => typeof c.id === "number" ? c.id : 0)) + 1;
    setCardPool(p => [...p, { id, ...data }]);
    setDeckCounts(p => {
      const total = Object.values(p).reduce((a, b) => a + b, 0);
      return { ...p, [id]: total < 30 ? 1 : 0 };
    });
  }
  function editCard(id, data) {
    setCardPool(p => p.map(c => c.id === id ? { ...c, ...data } : c));
  }
  function deleteCard(id) {
    setCardPool(p => p.filter(c => c.id !== id));
    setDeckCounts(p => { const n = { ...p }; delete n[id]; return n; });
  }
  function handleImageUpload(cardId, dataUrl) {
    setCardImages(p => ({ ...p, [cardId]: dataUrl }));
    setCardPool(p => p.map(c => c.id === cardId ? { ...c, image: dataUrl } : c));
  }

  const myColor = pvpRole === "host" ? "blue" : "red";
  const isPVPMyTurn = !battle || battle.mode !== "pvp" || battle.active === myColor;

  if (screen === "battle" && battle) {
    return (
      <BattleScreen
        battle={battle} confirmLeave={confirmLeave}
        onRequestBack={handleRequestBack}
        onLeaveToLobby={handleLeaveToLobby}
        onEndTurn={() => { if (isPVPMyTurn) endTurn(battle.active); }}
        onCellClick={battle.mode === "pvp"
          ? (row, col, extra) => { if (isPVPMyTurn) handleCellClick(row, col, extra); }
          : handleCellClick}
        onSummon={battle.mode === "pvp"
          ? (hi, row, col) => { if (isPVPMyTurn) handleSummon(hi, row, col); }
          : handleSummon}
        onSetConfirmLeave={setConfirmLeave}
        cardImages={cardImages}
        pvpRole={pvpRole}
        pvpStatus={pvpStatus}
        pvpError={error}
      />
    );
  }
  if (screen === "deck") {
    return (
      <DeckScreen
        cardPool={cardPool} deckCounts={deckCounts} deckTotal={deckTotal}
        playerGenerator={playerGenerator} setPlayerGenerator={setPlayerGenerator}
        onInc={incCount} onDec={decCount}
        onBack={() => setScreen("lobby")}
      />
    );
  }
  if (screen === "dex") {
    return (
      <DexScreen
        cardPool={cardPool}
        onAddCard={addCard} onEditCard={editCard} onDeleteCard={deleteCard}
        onBack={() => setScreen("lobby")}
        onImageUpload={handleImageUpload}
      />
    );
  }
  return (
    <LobbyScreen
      playerGenerator={playerGenerator}
      setPlayerGenerator={setPlayerGenerator}
      deckTotal={deckTotal}
      onStart={mode => {
        if (deckTotal === 0 || pvpStatus === "waiting" || pvpStatus === "playing") return;
        startBattle(mode); setScreen("battle");
      }}
      onCancelRoom={async () => { await leaveRoom(); setBattle(null); }}
      onResumePVP={() => setScreen("battle")}
      onNav={setScreen}
      onCreateRoom={handleCreateRoom}
      onJoinRoom={handleJoinRoom}
      pvpStatus={pvpStatus}
      pvpRole={pvpRole}
      roomId={roomId}
      error={error}
      inputRoomId={inputRoomId}
      setInputRoomId={setInputRoomId}
    />
  );
}
