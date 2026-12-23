import { useState } from 'react';
import { TYPES, ATTRS, ATTR_LABELS, RANGE_TYPE } from '../constants/index.js';
import { CardGrid } from '../components/CardDesign.jsx';
import { effectOptionsFor, effectOption, effectKeyOf, validateCustomCard, isSealed, CUSTOM_TAGS } from '../engine/customCards.js';

const ALL_ATTRS = { ...ATTRS, CRYSTAL: "crystal", TRUMP: "trump", EU: "eu" };
const BLANK_FORM = {
  name: "", cost: 1, hp: 1, atk: 1, hRange: 1, vRange: 1,
  rangeType: RANGE_TYPE.RECT, dRange: 2, type: TYPES.UNIT, attr: ATTRS.NONE,
  effectKey: "none", effectAmount: 1, effectAttr: ATTRS.DRAGON, tags: [],
};

export function DexScreen({ cardPool, onAddCard, onEditCard, onDeleteCard, onBack, onImageUpload, cardImages }) {
  const [form, setForm] = useState(BLANK_FORM);
  const [editId, setEditId] = useState(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState(null);
  const [imgTargetId, setImgTargetId] = useState(null);
  const [search, setSearch] = useState("");
  const [filterAttr, setFilterAttr] = useState("all");
  const [filterType, setFilterType] = useState("all");
  const [filterCost, setFilterCost] = useState("all");

  const filtered = cardPool.filter(c => {
    if (search && !(c.name || "").includes(search)) return false;
    if (filterAttr !== "all" && c.attr !== filterAttr) return false;
    if (filterType !== "all" && c.type !== filterType) return false;
    if (filterCost !== "all" && c.cost !== +filterCost) return false;
    return true;
  });

  const isSpellMagic = form.type === TYPES.SPELL || form.type === TYPES.MAGIC;
  const options = effectOptionsFor(form.type);
  const opt = options.some(o => o.key === form.effectKey) ? effectOption(form.effectKey) : options[0];

  // 効果テキストは効果から自動生成する（相手に見える説明と実際の効果がずれない）
  function buildCard() {
    const amount = opt.amount
      ? Math.max(opt.amount[0], Math.min(opt.amount[1], +form.effectAmount || opt.amount[0])) : 1;
    const base = {
      name: (form.name || "").trim(),
      cost: Math.max(0, Math.min(89, +form.cost || 0)),
      hp: isSpellMagic ? 0 : Math.max(0, +form.hp || 0),
      atk: isSpellMagic ? 0 : Math.max(0, +form.atk || 0),
      hRange: [1, 3, 5].includes(+form.hRange) ? +form.hRange : 1,
      vRange: Math.max(1, +form.vRange || 1),
      rangeType: form.rangeType, dRange: Math.max(1, Math.min(5, +form.dRange || 2)),
      type: form.type, attr: form.attr,
      tags: isSpellMagic ? [] : [...form.tags], custom: true,
    };
    if (opt.key === "none") return { ...base, effect: null, targetType: "none", desc: "" };
    const { effect, targetType } = opt.make(amount, form.effectAttr, base);
    return { ...base, effect, targetType,
      desc: opt.desc(amount, ATTR_LABELS[form.effectAttr] || form.effectAttr, base) };
  }
  const draft = buildCard();
  const validation = validateCustomCard(draft);

  function startEdit(card) {
    // 公式カードは直接編集できない（公平性のため）。複製して自作カードとして作る
    setEditId(card.custom ? card.id : null);
    setForm({
      name: card.custom ? card.name : `${card.name}（自作）`,
      cost: Math.min(89, card.cost), hp: card.hp, atk: card.atk,
      hRange: card.hRange || 1, vRange: card.vRange || 1,
      rangeType: card.rangeType || RANGE_TYPE.RECT, dRange: card.dRange || 2,
      type: card.type, attr: card.attr || ATTRS.NONE,
      effectKey: effectKeyOf(card), effectAmount: card.effect?.amount ?? 1,
      effectAttr: (Array.isArray(card.effect?.filter?.attr)
        ? card.effect.filter.attr[0] : card.effect?.filter?.attr) || ATTRS.DRAGON,
      tags: (card.tags || []).filter(t => CUSTOM_TAGS.includes(t)),
    });
    window.scrollTo(0, 0);
  }
  function cancelEdit() { setEditId(null); setForm(BLANK_FORM); }
  function save() {
    if (!draft.name || !validation.ok) return;
    if (editId != null) { onEditCard(editId, draft); cancelEdit(); }
    else { onAddCard(draft); setForm(BLANK_FORM); }
  }
  const toggleTag = t => setForm(f => ({
    ...f, tags: f.tags.includes(t) ? f.tags.filter(x => x !== t) : [...f.tags, t] }));

  const sel = "w-full border border-black px-2 py-1 text-sm";
  return (
    <div className="min-h-screen bg-white text-black px-3 py-4">
      <input type="file" accept="image/*" className="hidden" id="img-upload"
        onChange={e => {
          const file = e.target.files?.[0];
          if (!file || imgTargetId == null) return;
          const reader = new FileReader();
          reader.onload = ev => onImageUpload(imgTargetId, ev.target.result);
          reader.readAsDataURL(file);
          setImgTargetId(null); e.target.value = "";
        }}/>
      <div className="max-w-sm mx-auto">
        <div className="flex items-center justify-between mb-3">
          <button onClick={() => { cancelEdit(); onBack(); }} className="text-black text-sm">← ロビー</button>
          <h2 className="font-bold tracking-widest">カード図鑑</h2>
          <div className="w-12"/>
        </div>
        <div className="text-xs text-gray-500 mb-2">
          カードを長押しで拡大表示。自作カードは保存され、公平ポイントの予算内であればオンライン対戦でも使えます。
          封印カード（コスト90以上）はテスト前のため使えません。
        </div>

        <div className="border border-black p-3 mb-3">
          <div className="text-xs font-bold mb-2">{editId != null ? "自作カード編集" : "自作カード追加"}</div>
          <input className="w-full border border-black px-2 py-1 mb-2 text-sm" placeholder="カード名"
            value={form.name} onChange={e => setForm({ ...form, name: e.target.value })}/>
          <div className="grid grid-cols-2 gap-2 mb-2">
            {[["cost", "コスト（0〜89）"], ["hp", "体力"], ["atk", "攻撃"], ["vRange", "縦射程"]].map(([k, label]) => (
              <label key={k} className="text-xs">{label}
                <input type="number" min={0} disabled={isSpellMagic && (k === "hp" || k === "atk")}
                  className="w-full border border-black px-2 py-1 text-sm disabled:bg-gray-100"
                  value={isSpellMagic && (k === "hp" || k === "atk") ? 0 : form[k]}
                  onChange={e => setForm({ ...form, [k]: e.target.value })}/>
              </label>
            ))}
            <label className="text-xs col-span-2">射程タイプ
              <select className={sel} value={form.rangeType}
                onChange={e => setForm({ ...form, rangeType: e.target.value })}>
                <option value={RANGE_TYPE.RECT}>長方形（H×V）</option>
                <option value={RANGE_TYPE.DIAMOND}>距離（ひし形）</option>
              </select>
            </label>
            {form.rangeType === RANGE_TYPE.RECT ? (
              <label className="text-xs col-span-2">横射程
                <select className={sel} value={form.hRange}
                  onChange={e => setForm({ ...form, hRange: e.target.value })}>
                  <option value={1}>① 自分の列のみ</option>
                  <option value={3}>③ 左右1列まで</option>
                  <option value={5}>⑤ 左右2列まで</option>
                </select>
              </label>
            ) : (
              <label className="text-xs col-span-2">距離射程（1〜5）
                <input type="number" min={1} max={5} className={sel} value={form.dRange}
                  onChange={e => setForm({ ...form, dRange: e.target.value })}/>
              </label>
            )}
            <label className="text-xs col-span-2">系統
              <select className={sel} value={form.type}
                onChange={e => setForm({ ...form, type: e.target.value, effectKey: "none" })}>
                <option value={TYPES.UNIT}>ユニット</option>
                <option value={TYPES.TANK}>タンク</option>
                <option value={TYPES.FACILITY}>施設</option>
                <option value={TYPES.SPELL}>スペル（使い捨て）</option>
                <option value={TYPES.MAGIC}>魔法（繰り返し使用可）</option>
              </select>
            </label>
            <label className="text-xs col-span-2">属性
              <select className={sel} value={form.attr}
                onChange={e => setForm({ ...form, attr: e.target.value })}>
                {Object.entries(ALL_ATTRS).map(([k, v]) => (
                  <option key={v} value={v}>{ATTR_LABELS[v] || "無属性"}</option>))}
              </select>
            </label>
            <label className="text-xs col-span-2">効果
              <select className={sel} value={opt.key}
                onChange={e => setForm({ ...form, effectKey: e.target.value })}>
                {options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            </label>
            {opt.amount && (
              <label className="text-xs col-span-2">効果の数値（{opt.amount[0]}〜{opt.amount[1]}）
                <input type="number" min={opt.amount[0]} max={opt.amount[1]} className={sel}
                  value={form.effectAmount}
                  onChange={e => setForm({ ...form, effectAmount: e.target.value })}/>
              </label>
            )}
            {opt.attrFilter && (
              <label className="text-xs col-span-2">対象属性
                <select className={sel} value={form.effectAttr}
                  onChange={e => setForm({ ...form, effectAttr: e.target.value })}>
                  {Object.entries(ALL_ATTRS).filter(([, v]) => v !== "none").map(([k, v]) => (
                    <option key={v} value={v}>{ATTR_LABELS[v]}</option>))}
                </select>
              </label>
            )}
            {!isSpellMagic && (
              <div className="text-xs col-span-2">タグ
                <div className="flex gap-1 flex-wrap mt-1">
                  {CUSTOM_TAGS.map(t => (
                    <button key={t} type="button" onClick={() => toggleTag(t)}
                      className={`px-2 py-0.5 border text-xs ${form.tags.includes(t) ? "border-black bg-gray-200 font-bold" : "border-gray-300"}`}>
                      {t}
                    </button>))}
                </div>
              </div>
            )}
          </div>

          <div className={`border p-2 mb-2 text-xs ${validation.ok ? "border-black" : "border-red-600 text-red-700"}`}>
            公平ポイント: <b>{Number.isFinite(validation.points) ? validation.points : "—"}</b>
            {" / 予算 "}<b>{validation.budget}</b>
            {draft.desc && <div className="mt-1">効果: {draft.desc}</div>}
            {!validation.ok && draft.name && <div className="mt-1 font-bold">{validation.reason}</div>}
          </div>

          <div className="flex gap-2">
            <button onClick={save} disabled={!draft.name || !validation.ok}
              className="flex-1 bg-black text-white font-bold py-2 disabled:opacity-40">
              {editId != null ? "保存" : "追加"}
            </button>
            {editId != null && (
              <button onClick={cancelEdit} className="px-4 border border-black font-bold">キャンセル</button>)}
          </div>
        </div>

        <div className="border border-black p-2 mb-3 flex flex-col gap-1.5">
          <input className="w-full border border-black px-2 py-1 text-sm" placeholder="カード名で検索"
            value={search} onChange={e => setSearch(e.target.value)}/>
          <div className="flex gap-1 flex-wrap">
            <select className="border border-black px-1 py-0.5 text-xs" value={filterAttr}
              onChange={e => setFilterAttr(e.target.value)}>
              <option value="all">全属性</option>
              {Object.entries(ATTR_LABELS).filter(([, v]) => v).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>))}
            </select>
            <select className="border border-black px-1 py-0.5 text-xs" value={filterType}
              onChange={e => setFilterType(e.target.value)}>
              <option value="all">全種類</option>
              <option value={TYPES.UNIT}>ユニット</option>
              <option value={TYPES.TANK}>タンク</option>
              <option value={TYPES.FACILITY}>施設</option>
              <option value={TYPES.SPELL}>スペル</option>
              <option value={TYPES.MAGIC}>魔法</option>
            </select>
            <select className="border border-black px-1 py-0.5 text-xs" value={filterCost}
              onChange={e => setFilterCost(e.target.value)}>
              <option value="all">全コスト</option>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
        </div>

        <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(3,1fr)" }}>
          {filtered.map(c => (
            <div key={c.id} className="flex flex-col gap-1">
              <CardGrid card={c} image={cardImages?.[c.id] || c.image}/>
              <div className="flex gap-1">
                <button onClick={() => startEdit(c)} className="flex-1 text-xs border border-black py-0.5">
                  {c.custom ? "編集" : "複製"}
                </button>
                {c.custom && (deleteConfirmId === c.id ? (
                  <div className="flex gap-1 flex-1">
                    <button onClick={() => { onDeleteCard(c.id); setDeleteConfirmId(null); }}
                      className="flex-1 text-xs bg-black text-white py-0.5">確定</button>
                    <button onClick={() => setDeleteConfirmId(null)}
                      className="flex-1 text-xs border border-black py-0.5">取消</button>
                  </div>
                ) : (
                  <button onClick={() => setDeleteConfirmId(c.id)}
                    className="flex-1 text-xs border border-black py-0.5">削除</button>
                ))}
                {c.custom && (
                  <label className="flex-1 text-xs border border-black py-0.5 text-center cursor-pointer"
                    onClick={() => { setImgTargetId(c.id); document.getElementById('img-upload').click(); }}>
                    画像
                  </label>
                )}
              </div>
              {isSealed(c) && <div className="text-xs text-center text-gray-500">封印中（テスト前）</div>}
            </div>
          ))}
        </div>
        <div className="h-8"/>
      </div>
    </div>
  );
}
