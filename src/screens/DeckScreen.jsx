import { useState, useEffect, useRef } from 'react';
import { ATTR_LABELS, GENERATOR_INFO, TYPES } from '../constants/index.js';
import { CardGrid } from '../components/CardDesign.jsx';
import { SkinPreview } from '../components/SkinFrame.jsx';
import { getOwnedSkins, getDeckSkins, setCardSkin, getUsedSkinIds, pruneDeckSkins, renameDeckSkins, getSkinName } from '../skins/skinManager.js';
import { isSealed } from '../engine/customCards.js';
import { applyOverlay, compressImageFile, sanitizeOverlays } from '../engine/overlays.js';

const DECK_SIZE = 15;
const EMPTY_DECK = { name: "", counts: {}, generator: "water", overlays: {} };
const CORE_ENTRY = { id: "core", name: "コア", cost: 0, hp: 10, atk: 0, type: "unit", attr: "none", tags: [], desc: "" };

export function DeckScreen({ cardPool, cardImages, onBack, activeDeck, onActiveDeckChange }) {
  const [decks, setDecks] = useState(() => {
    try { const p = JSON.parse(localStorage.getItem("decks") || "[]"); return Array.isArray(p) ? p : []; } catch { return []; }
  });
  const [editing, setEditing] = useState({ ...EMPTY_DECK, ...(activeDeck || {}), counts: { ...(activeDeck?.counts || {}) }, overlays: sanitizeOverlays(activeDeck?.overlays) });
  const [editingIdx, setEditingIdx] = useState(null);

  // スキン関連
  const [ownedSkins, setOwnedSkins] = useState([]);
  const [deckSkins, setDeckSkins] = useState({});
  const [usedIds, setUsedIds] = useState(new Set());
  const [skinTargetKey, setSkinTargetKey] = useState(null);

  // 検索
  const [search, setSearch] = useState("");
  const [filterAttr, setFilterAttr] = useState("all");
  const [filterType, setFilterType] = useState("all");
  const [filterCost, setFilterCost] = useState("all");

  const deckTotal = Object.values(editing.counts || {}).reduce((a, b) => a + (+b || 0), 0);
  const deckValid = deckTotal === DECK_SIZE;

  function refreshSkins() {
    setOwnedSkins(getOwnedSkins());
    setDeckSkins(getDeckSkins());
    setUsedIds(getUsedSkinIds());
  }
    useEffect(() => { pruneDeckSkins(decks); refreshSkins(); }, []);

  const cardKey = (deckName, cardId, index) => `${deckName || "noname"}-${cardId}-${index}`;

  function saveDecks(newDecks) {
    setDecks(newDecks);
    localStorage.setItem("decks", JSON.stringify(newDecks));
  }

  function saveDeck() {
    if (!(editing.name || "").trim()) { alert("デッキ名を入力してください"); return; }
    if (!deckValid) { alert(`デッキは${DECK_SIZE}枚ちょうどにしてください（現在${deckTotal}枚）`); return; }
    const newDecks = [...decks];
    if (editingIdx !== null) {
      renameDeckSkins(decks[editingIdx]?.name, editing.name);  // 名前を変えてもスキンを引き継ぐ
      newDecks[editingIdx] = editing;
    } else {
      newDecks.push(editing);
      setEditingIdx(newDecks.length - 1);
    }
    saveDecks(newDecks);
    pruneDeckSkins(newDecks);   // 減らした枚数分などの不要な割り当てを解除
    refreshSkins();
    onActiveDeckChange(editing);
    alert("保存しました！");
  }

  function loadDeck(idx) {
    setEditing({ ...EMPTY_DECK, ...decks[idx], counts: { ...(decks[idx]?.counts || {}) }, overlays: sanitizeOverlays(decks[idx]?.overlays) });
    setEditingIdx(idx);
    onActiveDeckChange(decks[idx]);
  }

   function deleteDeck(idx) {
    const newDecks = decks.filter((_, i) => i !== idx);
    saveDecks(newDecks);
    pruneDeckSkins(newDecks);
    refreshSkins();
    if (editingIdx === idx) { setEditing({ ...EMPTY_DECK }); setEditingIdx(null); }
    else if (editingIdx !== null && editingIdx > idx) setEditingIdx(editingIdx - 1);
   }

  function newDeck() { setEditing({ ...EMPTY_DECK }); setEditingIdx(null); }

  function incCount(id) {
    const card = cardPool.find(c => c.id === id);
    if (card && isSealed(card)) { alert("封印カードはデッキに入れられません"); return; }
    // 上限判定は最新の counts から行う（stale な deckTotal だと連打で上限を超える）
    setEditing(e => {
      const counts = e.counts || {};
      const total = Object.values(counts).reduce((a, b) => a + (+b || 0), 0);
      if (total >= DECK_SIZE) return e;
      return { ...e, counts: { ...counts, [id]: (+counts[id] || 0) + 1 } };
    });
  }
  function decCount(id) {
    setEditing(e => ({ ...e, counts: { ...(e.counts || {}), [id]: Math.max(0, (+e.counts?.[id] || 0) - 1) } }));
  }

  function applySkin(instanceId) {
    if (!skinTargetKey) return;
    setCardSkin(skinTargetKey, instanceId);
    refreshSkins();
    setSkinTargetKey(null);
  }
  function removeSkinFromCard(key) {
    setCardSkin(key, null);
    refreshSkins();
  }

  // オリジナル設定（名前・イラストの上書き。設定しなければ初期のまま）
  const overlayImgRef = useRef(null);
  const overlayTargetRef = useRef(null);
  function setOverlay(cardId, patch) {
    setEditing(e => {
      const overlays = { ...(e.overlays || {}) };
      const next = { ...(overlays[cardId] || {}), ...patch };
      if (!next.name) delete next.name;
      if (!next.image) delete next.image;
      if (next.name || next.image) overlays[cardId] = next;
      else delete overlays[cardId];
      return { ...e, overlays };
    });
  }
  async function handleOverlayImage(file) {
    const cardId = overlayTargetRef.current;
    if (!file || cardId == null) return;
    try {
      const dataUrl = await compressImageFile(file);
      setOverlay(cardId, { image: dataUrl });
    } catch {
      alert("画像を読み込めませんでした");
    }
  }

  const filtered = cardPool.filter(c => {
    if (search && !(c.name || "").includes(search)) return false;
    if (filterAttr !== "all" && c.attr !== filterAttr) return false;
    if (filterType !== "all" && c.type !== filterType) return false;
    if (filterCost !== "all" && c.cost !== +filterCost) return false;
    return true;
  });

  // スキン設定対象: コア + デッキ内の各カード（1枚ずつ）
  const skinTargets = [{ card: CORE_ENTRY, key: cardKey(editing.name, "core", 0) }];
  cardPool.forEach(c => {
    const cnt = editing.counts?.[c.id] || 0;
    for (let i = 0; i < cnt; i++) skinTargets.push({ card: c, key: cardKey(editing.name, c.id, i) });
  });

  const selectableSkins = ownedSkins.filter(
    s => !usedIds.has(s.instanceId) || (skinTargetKey && deckSkins[skinTargetKey] === s.instanceId)
  );

  return (
    <div className="min-h-screen bg-white text-black px-3 py-4">
      <div className="max-w-sm mx-auto">
        <div className="flex items-center justify-between mb-3">
          <button onClick={onBack} className="text-black text-sm">← ロビー</button>
          <h2 className="font-bold tracking-widest">デッキ編成</h2>
          <div className={`text-sm font-mono ${deckValid ? "" : "text-red-600 font-bold"}`}>{deckTotal}/{DECK_SIZE}</div>
        </div>

        {/* デッキ名・発電機 */}
        <div className="border border-black p-2 mb-3 flex flex-col gap-2">
          <input
            className="w-full border border-black px-2 py-1 text-sm"
            placeholder="デッキ名"
            value={editing.name || ""}
            onChange={e => setEditing(d => ({ ...d, name: e.target.value }))}
          />
          <div className="text-xs font-bold">発電機</div>
          <div className="grid grid-cols-3 gap-1">
            {Object.entries(GENERATOR_INFO).map(([key, val]) => (
              <button key={key}
                onClick={() => setEditing(d => ({ ...d, generator: key }))}
                className={`p-1.5 border text-xs flex flex-col items-center ${editing.generator === key ? "border-black bg-gray-100 font-bold" : "border-gray-300"}`}>
                <span>{val.name}</span>
                <span className="text-gray-500 font-normal leading-tight mt-0.5" style={{ fontSize: "0.5rem" }}>{val.desc}</span>
              </button>
            ))}
          </div>
          {!deckValid && (
            <div className="text-xs text-red-600">{DECK_SIZE}枚ちょうどで保存・対戦できます（あと{DECK_SIZE - deckTotal}枚）</div>
          )}
          <div className="flex gap-2">
            <button onClick={saveDeck} className="flex-1 bg-black text-white font-bold py-1.5 text-sm">保存</button>
            <button onClick={newDeck} className="px-3 border border-black text-sm">新規</button>
          </div>
        </div>

        {/* 保存済みデッキ */}
        {decks.length > 0 && (
          <div className="border border-black p-2 mb-3">
            <div className="text-xs font-bold mb-1">保存済みデッキ</div>
            <div className="flex flex-col gap-1">
              {decks.map((d, i) => {
                const n = Object.values(d.counts || {}).reduce((a, b) => a + (+b || 0), 0);
                return (
                  <div key={i} className={`flex items-center gap-2 p-1 border ${editingIdx === i ? "border-black bg-gray-50" : "border-gray-200"}`}>
                    <button onClick={() => loadDeck(i)} className="flex-1 text-left text-sm font-bold truncate">{d.name}</button>
                    <span className="text-xs text-gray-500 flex-shrink-0">{GENERATOR_INFO[d.generator]?.name}</span>
                    <span className={`text-xs flex-shrink-0 ${n === DECK_SIZE ? "text-gray-500" : "text-red-600 font-bold"}`}>{n}枚</span>
                    <button onClick={() => deleteDeck(i)} className="text-xs text-gray-400 border border-gray-300 px-1 flex-shrink-0">削</button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* スキン設定（コア + デッキ内カード） */}
        <div className="border border-black p-2 mb-3">
          <div className="text-xs font-bold mb-2">スキン設定（カードをタップ）</div>

          {skinTargetKey && (
            <div className="mb-2 border border-black p-2 bg-gray-50">
              <div className="text-xs font-bold mb-1">適用するスキンを選択</div>
              <div className="grid gap-1.5" style={{ gridTemplateColumns: "repeat(5,1fr)" }}>
                {selectableSkins.map(s => (
                  <button key={s.instanceId}
                    onClick={() => applySkin(s.instanceId)}
                    className={`flex flex-col items-center gap-0.5 p-0.5 border ${deckSkins[skinTargetKey] === s.instanceId ? "border-black bg-gray-100" : "border-gray-300"}`}>
                    <SkinPreview skin={s} w={32} h={46}/>
                    <span style={{ fontSize: "0.38rem" }} className="truncate w-full text-center">{getSkinName(s)}</span>
                  </button>
                ))}
                {selectableSkins.length === 0 && (
                  <div className="col-span-5 text-xs text-gray-400 text-center py-2">使用可能なスキンがありません</div>
                )}
              </div>
              <div className="flex gap-2 mt-2">
                {deckSkins[skinTargetKey] && (
                  <button onClick={() => { removeSkinFromCard(skinTargetKey); setSkinTargetKey(null); }}
                    className="flex-1 border border-black text-xs py-1">スキン解除</button>
                )}
                <button onClick={() => setSkinTargetKey(null)}
                  className="flex-1 border border-black text-xs py-1">キャンセル</button>
              </div>
            </div>
          )}

          <div className="grid gap-1.5" style={{ gridTemplateColumns: "repeat(4,1fr)" }}>
            {skinTargets.map(({ card, key }) => {
              const sid = deckSkins[key];
              const skin = sid ? ownedSkins.find(s => s.instanceId === sid) || null : null;
              return (
                <button key={key}
                  onClick={() => setSkinTargetKey(skinTargetKey === key ? null : key)}
                  className={`flex flex-col items-center gap-0.5 p-0.5 border ${skinTargetKey === key ? "border-black bg-gray-50" : "border-gray-200"}`}>
                  <div className="w-full pointer-events-none">
                    {(() => { const oc = applyOverlay(card, editing.overlays); return <CardGrid card={oc} image={oc.image || cardImages?.[card.id] || card.image} skin={skin}/>; })()}
                  </div>
                  <span style={{ fontSize: "0.4rem" }} className="truncate w-full text-center">
                    {skin ? getSkinName(skin) : "スキンなし"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>


        {/* オリジナル設定（デッキ内カードの名前・イラスト上書き） */}
        <div className="border border-black p-2 mb-3">
          <div className="text-xs font-bold mb-1">オリジナル設定（名前・イラスト）</div>
          <div className="text-xs text-gray-500 mb-2">
            デッキのカードに自分の名前とイラストを設定できます。設定しなければ初期のままです。
            性能は変わらず、相手の画面にも表示されます（元のカード名は長押し拡大で確認できます）。保存ボタンで確定します。
          </div>
          <input type="file" accept="image/*" className="hidden" ref={overlayImgRef}
            onChange={e => { handleOverlayImage(e.target.files?.[0]); e.target.value = ""; }}/>
          {cardPool.filter(c => (editing.counts?.[c.id] || 0) > 0).length === 0 && (
            <div className="text-xs text-gray-400 text-center py-2">デッキにカードを入れると設定できます</div>
          )}
          <div className="flex flex-col gap-2">
            {cardPool.filter(c => (editing.counts?.[c.id] || 0) > 0).map(c => {
              const ov = editing.overlays?.[c.id] || {};
              const oc = applyOverlay(c, editing.overlays);
              return (
                <div key={c.id} className="flex gap-2 items-start border border-gray-200 p-1.5">
                  <div style={{ width: 59 }} className="flex-shrink-0 pointer-events-none">
                    <CardGrid card={oc} image={oc.image || cardImages?.[c.id] || c.image}/>
                  </div>
                  <div className="flex-1 flex flex-col gap-1 min-w-0">
                    <div className="text-xs text-gray-500 truncate">元のカード: {c.name}（×{editing.counts[c.id]}）</div>
                    <input
                      className="w-full border border-black px-2 py-1 text-sm"
                      placeholder="オリジナル名（空欄なら初期のまま）"
                      maxLength={20}
                      value={ov.name || ""}
                      onChange={e => setOverlay(c.id, { name: e.target.value ? e.target.value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 20) : null })}
                    />
                    <div className="flex gap-1">
                      <button className="flex-1 border border-black text-xs py-1"
                        onClick={() => { overlayTargetRef.current = c.id; overlayImgRef.current?.click(); }}>
                        {ov.image ? "イラスト変更" : "イラスト設定"}
                      </button>
                      {(ov.name || ov.image) && (
                        <button className="border border-gray-300 text-xs px-2 py-1"
                          onClick={() => setOverlay(c.id, { name: null, image: null })}>
                          リセット
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {Object.keys(editing.overlays || {}).length > 0 && (
            <button className="w-full border border-black text-xs py-1 mt-2"
              onClick={() => setEditing(e => ({ ...e, overlays: {} }))}>
              オリジナル設定を全てリセット
            </button>
          )}
        </div>

        {/* 検索フィルター */}
        <div className="border border-black p-2 mb-3 flex flex-col gap-1.5">
          <input className="w-full border border-black px-2 py-1 text-sm"
            placeholder="カード名で検索" value={search}
            onChange={e => setSearch(e.target.value)}/>
          <div className="flex gap-1 flex-wrap">
            <select className="border border-black px-1 py-0.5 text-xs"
              value={filterAttr} onChange={e => setFilterAttr(e.target.value)}>
              <option value="all">全属性</option>
              {Object.entries(ATTR_LABELS).filter(([, v]) => v).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <select className="border border-black px-1 py-0.5 text-xs"
              value={filterType} onChange={e => setFilterType(e.target.value)}>
              <option value="all">全種類</option>
              <option value={TYPES.UNIT}>ユニット</option>
              <option value={TYPES.TANK}>タンク</option>
              <option value={TYPES.FACILITY}>施設</option>
              <option value={TYPES.SPELL}>スペル</option>
              <option value={TYPES.MAGIC}>魔法</option>
            </select>
            <select className="border border-black px-1 py-0.5 text-xs"
              value={filterCost} onChange={e => setFilterCost(e.target.value)}>
              <option value="all">全コスト</option>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
        </div>

        <div className="text-xs text-gray-500 mb-1">カードを長押しで拡大表示できます。封印カード（コスト90以上）はデッキに入れられません。</div>
        {/* カードグリッド（横3枚） */}
        <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(3,1fr)" }}>
          {filtered.map(c => (
            <CardGrid
              key={c.id}
              card={c}
              image={cardImages?.[c.id] || c.image}
              count={editing.counts?.[c.id] || 0}
              onInc={() => incCount(c.id)}
              onDec={() => decCount(c.id)}
            />
          ))}
        </div>
        <div className="h-8"/>
      </div>
    </div>
  );
}
