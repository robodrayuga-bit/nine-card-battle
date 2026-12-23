import { useState, useEffect, useRef } from 'react';
import { INITIAL_CARDS, CORE_CARD } from './constants/cards.js';
import { useBattle } from './hooks/useBattle.js';
import { usePVP } from './hooks/usePVP.js';
import { LobbyScreen } from './screens/LobbyScreen.jsx';
import { BattleScreen } from './screens/BattleScreen.jsx';
import { DeckScreen } from './screens/DeckScreen.jsx';
import { DexScreen } from './screens/DexScreen.jsx';
import { SkinScreen } from './screens/SkinScreen.jsx';
import { makeUnitFromCard } from './engine/effects.js';
import { buildDeck, applyTurnStart } from './engine/battle.js';
import { getDeckSkins, getOwnedSkins } from './skins/skinManager.js';
import { validateCustomCard, validateBattleCards, isSealed } from './engine/customCards.js';
import { sanitizeOverlays, sanitizeBattleOverlays, mergeOverlayImages } from './engine/overlays.js';

const DECK_SIZE = 15;

// 相手の不在秒数のしきい値
const ABSENT_NOTICE = 10;   // 「確認中」を表示
const ABSENT_GONE = 30;     // 「切断」と表示
const ABSENT_CLAIM = 60;    // 勝利して終了できる

// 自作カードの永続化（リロードで消えないように）
function loadCustomCards() {
  try {
    const saved = JSON.parse(localStorage.getItem("customCards") || "[]");
    if (!Array.isArray(saved)) return [];
    const officialIds = new Set(INITIAL_CARDS.map(c => String(c.id)));
    return saved.filter(c => c && c.custom && !officialIds.has(String(c.id))
      && validateCustomCard(c).ok);
  } catch { return []; }
}

function loadActiveDeck() {
  try {
    const saved = localStorage.getItem("activeDeck");
    return saved ? JSON.parse(saved) : null;
  } catch { return null; }
}

export default function App() {
  const [cardPool, setCardPool] = useState(() => [...INITIAL_CARDS, ...loadCustomCards()]);
  const [rejectMsg, setRejectMsg] = useState("");
  const [cardImages, setCardImages] = useState({});
  const [screen, setScreen] = useState("lobby");
  const [activeDeck, setActiveDeck] = useState(() => loadActiveDeck());

  const deckCounts = activeDeck?.counts || { 1: DECK_SIZE };
  const playerGenerator = activeDeck?.generator || "water";
  const deckName = activeDeck?.name || "noname";
  const myOverlays = sanitizeOverlays(activeDeck?.overlays);
  const deckTotal = Object.values(deckCounts).reduce((a, b) => a + b, 0);

  function deckOk() {
    // 保存デッキが存在しないカードIDを指していても、実際に組める枚数で判定する
    const validTotal = cardPool.reduce(
      (a, c) => a + Math.max(0, deckCounts[c.id] || 0), 0);
    if (validTotal !== DECK_SIZE) {
      alert(`デッキが${validTotal}枚です。${DECK_SIZE}枚ちょうどにしてください`);
      return false;
    }
    // 封印カード・予算超過の自作カードはどのモードでも使えない
    for (const c of cardPool) {
      if (!(deckCounts[c.id] > 0)) continue;
      if (isSealed(c)) { alert(`封印カード「${c.name}」は使えません`); return false; }
      if (c.custom && !validateCustomCard(c).ok) {
        alert(`自作カード「${c.name}」が公平ポイント予算を超えています`); return false;
      }
    }
    return true;
  }

  function handleActiveDeckChange(deck) {
    setActiveDeck(deck);
    localStorage.setItem("activeDeck", JSON.stringify(deck));
  }

  // ---- スキン付与ヘルパー（PVP用） ----
  function withSkins(cards) {
    const owned = getOwnedSkins();
    const ds = getDeckSkins();
    const idx = {};
    return cards.map(c => {
      const i = idx[c.id] || 0;
      idx[c.id] = i + 1;
      const sid = ds[`${deckName}-${c.id}-${i}`];
      return { ...c, skin: sid ? owned.find(s => s.instanceId === sid) || null : null };
    });
  }
  function coreSkin() {
    const sid = getDeckSkins()[`${deckName}-core-0`];
    return sid ? getOwnedSkins().find(s => s.instanceId === sid) || null : null;
  }

  // ---- バトル ----
  const pushStateRef = useRef(null);
  const battleRef = useRef(null);

  function handleAction() {
    setTimeout(() => {
      if (pushStateRef.current && battleRef.current?.mode === "pvp") {
        // 選択状態はローカルなものなので相手へ送らない
        // （決着 gameOver も含め、操作のたびに最新状態が送られる）
        pushStateRef.current({
          ...battleRef.current,
          selectedUnit: null, selectedSpell: null,
          selectedGrowth: null, selectedAbility: null,
        });
      }
    }, 10);
  }

  const {
    battle, confirmLeave,
    startBattle, requestBack, leaveToLobby, endTurn, nextPhase,
    handleCellClick, handleSummon, handleGrowthSelect, handleAbility,
    setConfirmLeave, setBattle,
  } = useBattle(
    cardPool, deckCounts, playerGenerator, handleAction,
    getDeckSkins(), getOwnedSkins(), deckName, myOverlays
  );
  battleRef.current = battle;

  // ---- PVP ----
  function handlePVPStateUpdate(newState) {
    if (newState) {
      // 相手のカード定義を検証する（自作カードは定義ごと同期されるので、
      // 予算超過・封印・改竄されたカードは受け付けない）
      const v = validateBattleCards(newState, INITIAL_CARDS);
      if (!v.ok) {
        setRejectMsg(`相手のデッキに使えないカードがあります: ${v.reason}`);
        return;
      }
      setRejectMsg("");
      // オリジナル設定は検証してから受け取る（画像は省略される分を前回分で補う）
      const overlays = mergeOverlayImages(battleRef.current?.overlays, newState.overlays);
      // 受信した状態は送信し返さない（push は自分の操作時のみ）
      setBattle({
        ...newState,
        overlays,
        selectedUnit: null, selectedSpell: null,
        selectedGrowth: null, selectedAbility: null,
      });
      setScreen("battle");
    }
  }

  const {
    roomId, inputRoomId, setInputRoomId,
    pvpRole, pvpStatus, error, absentSec,
    createRoom, joinRoom, pushState, leaveRoom,
  } = usePVP(handlePVPStateUpdate);

  useEffect(() => { pushStateRef.current = pushState; }, [pushState]);

  useEffect(() => {
    if (pvpStatus === "playing" && screen !== "battle") setScreen("battle");
  }, [pvpStatus]);

  const roomBusyRef = useRef(false); // 部屋作成/入室の二重実行防止

  async function handleCreateRoom() {
    if (roomBusyRef.current || !deckOk()) return;
    roomBusyRef.current = true;
    try {
      const pDeck = withSkins(buildDeck(cardPool, deckCounts));
      const rDeck = buildDeck(cardPool, deckCounts);
      const pHand = pDeck.splice(0, 4);
      const rHand = rDeck.splice(0, 4);
      const board = { blue: [[], [], []], red: [[], [], []] };
      board.blue[1] = [{ ...makeUnitFromCard(CORE_CARD), uid: "core-blue", atk: 0, skin: coreSkin() }];
      board.red[1]  = [{ ...makeUnitFromCard(CORE_CARD), uid: "core-red",  atk: 0 }];
      let state = {
        board,
        playerDeck: pDeck, aiDeck: rDeck,
        playerHand: pHand, aiHand: rHand,
        playerCost: 0, aiCost: 0,
        playerGrave: [], aiGrave: [],
        turn: 1, active: "blue", firstPlayer: "blue",
        playerGenerator, aiGenerator: "water",
        mode: "pvp", phase: "summon",
        overlays: { blue: myOverlays, red: {} },
        selectedUnit: null, selectedSpell: null, selectedGrowth: null, selectedAbility: null,
        log: ["バトル開始！"], gameOver: null,
      };
      state = applyTurnStart(state, "blue", playerGenerator);
      const id = await createRoom(state);
      if (id) {
        // 購読中にゲスト入室済みの新しい状態を受信していたら巻き戻さない
        setBattle(prev => (prev?.mode === "pvp" && (prev.rev || 0) > 0 ? prev : state));
      }
    } finally {
      roomBusyRef.current = false;
    }
  }

  async function handleJoinRoom(id) {
    if (roomBusyRef.current || !deckOk()) return;
    roomBusyRef.current = true;
    try {
      const myDeck = withSkins(buildDeck(cardPool, deckCounts));
      const myHand = myDeck.splice(0, 4);
      const state = await joinRoom(id, myDeck, myHand, playerGenerator, coreSkin(), myOverlays);
      if (state && !validateBattleCards(state, INITIAL_CARDS).ok) {
        alert(`相手のデッキに使えないカードがあります: ${validateBattleCards(state, INITIAL_CARDS).reason}`);
        leaveRoom();
        return;
      }
      if (state) {
        const cs = coreSkin();
        if (cs && state.board?.red?.[1]?.[0]) state.board.red[1][0].skin = cs;
        const guestState = {
          ...state, aiGenerator: playerGenerator, firstPlayer: "blue",
          overlays: sanitizeBattleOverlays(state.overlays),
          selectedUnit: null, selectedSpell: null, selectedGrowth: null, selectedAbility: null,
        };
        // 購読中にホストの初手を受信済みなら、古い入室直後の状態で上書きしない
        setBattle(prev => (prev?.mode === "pvp" && (prev.rev || 0) > (guestState.rev || 0)
          ? prev
          : guestState));
        setScreen("battle");
      }
    } finally {
      roomBusyRef.current = false;
    }
  }

  function handleRequestBack() {
    if (battle && !battle.gameOver) { setConfirmLeave(true); return; }
    handleLeaveToLobby();
  }
  function handleLeaveToLobby() {
    if (battle?.mode === "pvp") leaveRoom(!!battle.gameOver);
    leaveToLobby();
    setScreen("lobby");
  }
  
  function handleCancelRoom() {
    leaveRoom();
    leaveToLobby();
  }

  // 自作カードを保存（画像dataURLが大きすぎる場合は画像なしで保存を試みる）
  useEffect(() => {
    const customs = cardPool.filter(c => c.custom);
    try {
      localStorage.setItem("customCards", JSON.stringify(customs));
    } catch {
      try {
        localStorage.setItem("customCards",
          JSON.stringify(customs.map(c => ({ ...c, image: null }))));
      } catch { /* 保存できない環境では諦める */ }
    }
  }, [cardPool]);

  // ---- カード管理 ----
  const nextCardIdRef = useRef(null);
  function addCard(data) {
    // 削除したカードのIDを再利用しない（デッキ/スキンの参照先が変わるため）
    if (nextCardIdRef.current == null) {
      nextCardIdRef.current =
        Math.max(0, ...cardPool.map(c => typeof c.id === "number" ? c.id : 0)) + 1;
    }
    if (!validateCustomCard(data).ok) return;
    const id = nextCardIdRef.current++;
    setCardPool(p => [...p, { ...data, id, custom: true }]);
  }
  function editCard(id, data) {
    if (!validateCustomCard(data).ok) return;
    setCardPool(p => p.map(c => c.id === id && c.custom ? { ...c, ...data, id, custom: true } : c));
  }
  function deleteCard(id) { setCardPool(p => p.filter(c => !(c.id === id && c.custom))); }
  function handleImageUpload(cardId, dataUrl) {
    setCardImages(p => ({ ...p, [cardId]: dataUrl }));
    setCardPool(p => p.map(c => c.id === cardId ? { ...c, image: dataUrl } : c));
  }

  // ---- 画面 ----
  const myColor = pvpRole === "guest" ? "red" : "blue";
  const isPvp = battle?.mode === "pvp";
  const myTurn = !isPvp || battle.active === myColor;

  function claimWin() {
    setBattle(prev => prev
      ? { ...prev, gameOver: myColor, log: [...prev.log, "相手の切断により勝利"] }
      : prev);
    setTimeout(handleAction, 100);
  }

  if (screen === "battle") {
    if (!battle) {
      return (
        <div className="min-h-screen bg-white text-black flex items-center justify-center text-xs font-bold">
          バトルをロード中…
        </div>
      );
    }

    const showAbsent = isPvp && !battle.gameOver && absentSec >= ABSENT_NOTICE;
    return (
      <>
        <BattleScreen
          battle={battle} confirmLeave={confirmLeave}
          onRequestBack={handleRequestBack}
          onLeaveToLobby={handleLeaveToLobby}
          onEndTurn={() => { if (myTurn) endTurn(battle.active); }}
          onNextPhase={() => { if (myTurn) nextPhase(battle.active, battle.phase || "summon"); }}
          onAbility={isPvp ? () => { if (myTurn) handleAbility(); } : handleAbility}
          onCellClick={isPvp
            ? (row, col, extra) => { if (myTurn || row === -1) handleCellClick(row, col, extra); }
            : handleCellClick}
          onSummon={isPvp ? (hi, row, col) => { if (myTurn) handleSummon(hi, row, col); } : handleSummon}
          onGrowthSelect={isPvp ? hi => { if (myTurn) handleGrowthSelect(hi); } : handleGrowthSelect}
          onSetConfirmLeave={setConfirmLeave}
          cardImages={cardImages}
          pvpRole={pvpRole}
        />
        {rejectMsg && (
          <div className="fixed top-0 left-0 right-0 z-[62] pointer-events-none">
            <div className="mx-auto max-w-sm bg-red-700 text-white text-xs text-center py-2 px-3">
              {rejectMsg}
            </div>
          </div>
        )}
        {isPvp && error && (
          <div className="fixed top-0 left-0 right-0 z-[61] pointer-events-none">
            <div className="mx-auto max-w-sm bg-red-700 text-white text-xs text-center py-2 px-3">
              {error}
            </div>
          </div>
        )}
        {showAbsent && (
          <div className={`fixed ${error ? "top-8" : "top-0"} left-0 right-0 z-[60] pointer-events-none`}>
            <div className="mx-auto max-w-sm bg-black text-white text-xs text-center py-2 px-3">
              {absentSec < ABSENT_GONE
                ? `相手の接続を確認中…（${absentSec}秒）`
                : `相手が切断しました。復帰を待っています（${absentSec}秒）`}
              {absentSec >= ABSENT_CLAIM && (
                <button
                  onClick={claimWin}
                  className="pointer-events-auto ml-2 bg-white text-black font-bold px-2 py-0.5">
                  勝利して終了
                </button>
              )}
            </div>
          </div>
        )}
      </>
    );
  }

  if (screen === "deck") {
    return (
      <DeckScreen
        cardPool={cardPool} cardImages={cardImages}
        activeDeck={activeDeck} onActiveDeckChange={handleActiveDeckChange}
        onBack={() => setScreen("lobby")}
      />
    );
  }
  if (screen === "dex") {
    return (
      <DexScreen
        cardPool={cardPool} cardImages={cardImages}
        onAddCard={addCard} onEditCard={editCard} onDeleteCard={deleteCard}
        onBack={() => setScreen("lobby")} onImageUpload={handleImageUpload}
      />
    );
  }
  if (screen === "skins") return <SkinScreen onBack={() => setScreen("lobby")}/>;

  return (
    <LobbyScreen
      playerGenerator={playerGenerator}
      setPlayerGenerator={gen => handleActiveDeckChange({ ...activeDeck, generator: gen })}
      deckTotal={deckTotal}
      onStart={mode => {
        if (mode === "pvp") { setScreen("battle"); return; } // 対戦画面へ戻るだけ
        // PVP待機中/対戦中・部屋作成/入室中は他のモードを開始しない
        if (roomBusyRef.current || pvpStatus === "waiting" || pvpStatus === "playing") return;
        if (!deckOk()) return;
        startBattle(mode);
        setScreen("battle");
      }}
      onNav={setScreen}
      onCreateRoom={handleCreateRoom}
      onJoinRoom={handleJoinRoom}
      pvpStatus={pvpStatus} pvpRole={pvpRole} roomId={roomId} error={error}
      inputRoomId={inputRoomId} setInputRoomId={setInputRoomId}
      onCancelRoom={handleCancelRoom}
    />
  );
}
