import { useState, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase.js';

function generateRoomId() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

// 通信量を抑える: カード自体のアップロード画像(data:...)は除去する。
// オリジナル設定のイラストは、keepOverlaySide で指定した陣営分だけ残す
// （部屋作成時はホスト分、入室時はゲスト分を1回だけ送り、
//   以後の pushState では名前だけ送って画像は受信側で補う）。
function stripImages(obj, keepOverlaySide = null) {
  const clone = JSON.parse(JSON.stringify(obj));
  const stripCard = c => {
    if (c && typeof c.image === "string" && c.image.startsWith("data:")) c.image = null;
    if (c?.src) stripCard(c.src);
  };
  ["playerDeck", "aiDeck", "playerHand", "aiHand", "playerGrave", "aiGrave"]
    .forEach(k => (clone[k] || []).forEach(stripCard));
  ["blue", "red"].forEach(side =>
    (clone.board?.[side] || []).forEach(col => (col || []).forEach(stripCard)));
  if (clone.overlays) {
    for (const side of ["blue", "red"]) {
      if (side === keepOverlaySide) continue;
      for (const entry of Object.values(clone.overlays[side] || {})) {
        if (entry) delete entry.image;
      }
    }
  }
  return clone;
}

// 省略されたオリジナル画像を、既知の状態から補う
function restoreOverlayImages(state, known) {
  if (!state) return state;
  const overlays = { blue: { ...(state.overlays?.blue || {}) }, red: { ...(state.overlays?.red || {}) } };
  for (const side of ["blue", "red"]) {
    for (const [id, entry] of Object.entries(known?.overlays?.[side] || {})) {
      if (entry?.image && overlays[side][id] && !overlays[side][id].image) {
        overlays[side][id] = { ...overlays[side][id], image: entry.image };
      }
    }
  }
  return { ...state, overlays };
}

export function usePVP(onStateUpdate) {
  const [roomId, setRoomId] = useState("");
  const [inputRoomId, setInputRoomId] = useState("");
  const [pvpRole, setPvpRole] = useState(null);
  const [pvpStatus, setPvpStatus] = useState("idle");
  const [error, setError] = useState("");
  const [absentSec, setAbsentSec] = useState(0);

  const channelRef = useRef(null);
  const roleRef = useRef(null);
  const roomIdRef = useRef("");
  const statusRef = useRef("idle");
  const revRef = useRef(0);
  const absentSinceRef = useRef(null);
  const sendRef = useRef({ busy: false, pending: null });
  const busyRef = useRef(false);          // 部屋作成/入室の二重実行防止
  const lastStateRef = useRef(null);      // 購読中に受信した最新状態
  const opponentLeftRef = useRef(false);  // 相手が明示的に離脱した
  const onUpdateRef = useRef(onStateUpdate);
  onUpdateRef.current = onStateUpdate;

  const otherRole = () => (roleRef.current === "host" ? "guest" : "host");

  function setStatus(s) {
    if (s === "playing" && statusRef.current !== "playing") {
      const online = (channelRef.current?.presenceState?.()[otherRole()] || []).length > 0;
      absentSinceRef.current = online && !opponentLeftRef.current
        ? null
        : opponentLeftRef.current
          ? (absentSinceRef.current ?? Date.now() - 60000)
          : Date.now();
    }
    statusRef.current = s;
    setPvpStatus(s);
  }

  // 相手の離脱: 部屋は status='left' になり再利用できない。
  // 不在タイマーを即座に勝利宣言可能なところまで進める。
  function handleOpponentLeft(row) {
    if (row.updated_by === roleRef.current) return;
    opponentLeftRef.current = true;
    absentSinceRef.current = Date.now() - 60000;
    setAbsentSec(60);
    setError("相手が対戦を離脱しました");
    // 入室直後に離脱された場合も、対戦画面で勝利宣言できるようにする
    if (statusRef.current === "waiting") setStatus("playing");
  }

  function applyIncoming(row) {
    if (!row) return;
    if (row.status === "left") { handleOpponentLeft(row); return; }
    if (!row.state) return;
    if (row.updated_by === roleRef.current) return;
    const rev = row.state.rev || 0;
    // 同じ rev の再受信（visibility 復帰時の再取得など）で
    // 未送信の自分の操作を巻き戻さない
    if (rev <= revRef.current) return;
    revRef.current = rev;
    lastStateRef.current = row.state;
    if (roleRef.current === "host" && row.status === "ready") setStatus("playing");
    onUpdateRef.current?.(row.state, row.status);
  }

  // 購読が確立してから resolve する（入室/初手の更新を取りこぼさないため）
  function subscribeToRoom(id, role) {
    if (channelRef.current) supabase.removeChannel(channelRef.current);
    const other = role === "host" ? "guest" : "host";
    const ch = supabase.channel("room-" + id, { config: { presence: { key: role } } });
    channelRef.current = ch;

    return new Promise(resolve => {
      let settled = false;
      const done = ok => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), 5000);

      ch.on("postgres_changes", {
          event: "UPDATE", schema: "public", table: "rooms", filter: `id=eq.${id}`,
        }, payload => applyIncoming(payload.new))
        .on("presence", { event: "sync" }, () => {
          const online = (ch.presenceState()[other] || []).length > 0;
          if (online && !opponentLeftRef.current) {
            absentSinceRef.current = null;
            setAbsentSec(0);
          } else if (!absentSinceRef.current) {
            absentSinceRef.current = Date.now();
          }
        })
        .subscribe(status => {
          if (status === "SUBSCRIBED") {
            ch.track({ at: Date.now() }).catch(() => {});
            done(true);
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            done(false);
          }
        });
    });
  }

  // 作成/入室に失敗したときの後始末
  function resetConnection() {
    if (channelRef.current) supabase.removeChannel(channelRef.current);
    channelRef.current = null;
    roomIdRef.current = "";
    roleRef.current = null;
    revRef.current = 0;
    lastStateRef.current = null;
    opponentLeftRef.current = false;
    absentSinceRef.current = null;
    setRoomId(""); setPvpRole(null); setAbsentSec(0);
    setStatus("idle");
  }

  async function createRoom(initialState) {
    if (busyRef.current) return null;
    busyRef.current = true;
    try {
      setError("");
      for (let attempt = 0; attempt < 5; attempt++) {
        const id = generateRoomId();
        roleRef.current = "host";
        roomIdRef.current = id;
        revRef.current = 0;
        lastStateRef.current = null;
        opponentLeftRef.current = false;
        absentSinceRef.current = null;

        // insert 前に購読し、ゲスト入室（ready）を取りこぼさない
        if (!await subscribeToRoom(id, "host")) break;

        const { error: err } = await supabase.from("rooms").insert({
          id,
          state: stripImages({ ...initialState, rev: 0 }, "blue"),
          host_id: "host",
          status: "waiting",
          updated_by: "host",
        });
        if (!err) {
          setRoomId(id);
          setPvpRole("host");
          // 購読中にゲストが入室済みなら playing を waiting に戻さない
          if (statusRef.current !== "playing") setStatus("waiting");
          return id;
        }
        // ルームID衝突なら別のIDで再試行
        if (err.code !== "23505") break;
        if (channelRef.current) supabase.removeChannel(channelRef.current);
        channelRef.current = null;
        opponentLeftRef.current = false;
        absentSinceRef.current = null;
        setAbsentSec(0);
        setError("");
        if (statusRef.current !== "idle") setStatus("idle");
      }
      resetConnection();
      setError("部屋の作成に失敗しました");
      return null;
    } finally {
      busyRef.current = false;
    }
  }

  async function joinRoom(id, guestDeck, guestHand, guestGenerator, guestCoreSkin, guestOverlays) {
    if (busyRef.current) return null;
    busyRef.current = true;
    try {
      setError("");
      const rid = (id || "").trim().toUpperCase();
      if (!rid) { setError("ルームIDを入力してください"); return null; }
      const { data, error: err } = await supabase.from("rooms").select("*").eq("id", rid).single();
      if (err || !data) { setError("部屋が見つかりません"); return null; }
      if (data.status !== "waiting") { setError("この部屋はすでに満員です"); return null; }

      roleRef.current = "guest";
      roomIdRef.current = rid;
      revRef.current = data.state?.rev || 0;
      lastStateRef.current = null;
      opponentLeftRef.current = false;
      absentSinceRef.current = null;

      // 入室（ready 更新）前に購読し、ホストの初手を取りこぼさない
      if (!await subscribeToRoom(rid, "guest")) {
        resetConnection();
        setError("入室に失敗しました（接続エラー）");
        return null;
      }

      // ゲスト自身のデッキ・発電機・コアスキンを red 側に反映した初期状態
      const board = data.state?.board;
      const newState = stripImages({
        ...data.state,
        overlays: { blue: data.state?.overlays?.blue || {}, red: guestOverlays || {} },
        board: guestCoreSkin && board?.red?.[1]?.[0]
          ? { ...board, red: board.red.map((col, i) => (i === 1
              ? col.map((u, j) => (j === 0 ? { ...u, skin: guestCoreSkin } : u))
              : col)) }
          : board,
        aiDeck: guestDeck,
        aiHand: guestHand,
        aiCost: 0,
        aiGrave: [],
        aiGenerator: guestGenerator || "water",
        rev: (data.state?.rev || 0) + 1,
      }, "red");

      // status='waiting' の場合のみ更新（2人が同時に入室できないように）
      const { data: updated, error: err2 } = await supabase.from("rooms").update({
        guest_id: "guest", status: "ready", updated_by: "guest", state: newState,
      }).eq("id", rid).eq("status", "waiting").select();
      if (err2 || !updated || updated.length === 0) {
        resetConnection();
        setError(err2 ? "入室に失敗しました" : "この部屋はすでに満員です");
        return null;
      }

      setRoomId(rid);
      setPvpRole("guest");
      revRef.current = Math.max(revRef.current, newState.rev);
      setStatus("playing");

      // 購読開始直後にホストが進めていた場合に備え、最新状態を取り直す。
      // 購読経由で受信済みの状態の方が新しければそちらを使う。
      let latestState = newState;
      const { data: latest } = await supabase
        .from("rooms").select("state").eq("id", rid).single();
      if (latest?.state && (latest.state.rev || 0) > (latestState.rev || 0)) {
        latestState = latest.state;
      }
      if (lastStateRef.current
          && (lastStateRef.current.rev || 0) > (latestState.rev || 0)) {
        latestState = lastStateRef.current;
      }
      revRef.current = Math.max(revRef.current, latestState.rev || 0);
      // 自分が知っている画像（ホスト分は入室前の取得、ゲスト分は自分の設定）で補う
      return restoreOverlayImages(
        restoreOverlayImages(latestState, data.state),
        { overlays: { red: guestOverlays || {} } });
    } finally {
      busyRef.current = false;
    }
  }

  async function flush() {
    const q = sendRef.current;
    if (q.busy) return;
    q.busy = true;
    try {
      while (q.pending) {
        const item = q.pending;
        q.pending = null;
        let ok = false;
        for (let attempt = 0; attempt < 3 && !ok; attempt++) {
          if (attempt > 0) await new Promise(r => setTimeout(r, 500 * attempt));
          if (q.pending) break; // より新しい状態が来たらそちらを優先
          const { data, error: e } = await supabase.from("rooms").update({
            state: item.state,
            updated_by: item.role,
            updated_at: new Date().toISOString(),
          }).eq("id", item.roomId).select("id");
          ok = !e && !!data && data.length > 0;
          if (e) console.error("pushState failed", e);
        }
        if (roomIdRef.current === item.roomId) {
          if (ok) {
            setError(prev => (prev === "対戦状態の送信に失敗しました" ? "" : prev));
          } else if (!q.pending) {
            setError("対戦状態の送信に失敗しました");
          }
        }
      }
    } finally {
      q.busy = false;
    }
  }

  function pushState(state) {
    const id = roomIdRef.current;
    if (!id || !state || !roleRef.current) return;
    revRef.current += 1;
    sendRef.current.pending = {
      roomId: id,
      role: roleRef.current,
      state: stripImages({ ...state, rev: revRef.current }),
    };
    flush();
  }

  // finished=true（決着後に出る）なら、相手に最終状態が届く時間を待ってから部屋を削除
  function leaveRoom(finished = false) {
    const id = roomIdRef.current;
    const role = roleRef.current;
    const wasWaitingHost = role === "host" && statusRef.current === "waiting";

    if (channelRef.current) supabase.removeChannel(channelRef.current);
    channelRef.current = null;
    roomIdRef.current = "";
    roleRef.current = null;
    revRef.current = 0;
    lastStateRef.current = null;
    opponentLeftRef.current = false;
    absentSinceRef.current = null;
    // 送信キューは差し替えるだけ（送信中の最終状態は旧キューの flush が送り切る）
    sendRef.current = { busy: false, pending: null };
    setRoomId(""); setPvpRole(null); setAbsentSec(0); setError("");
    setStatus("idle");

    if (!id || !role) return;

    const markLeft = () => supabase.from("rooms").update({
      status: "left",
      updated_by: role,
      updated_at: new Date().toISOString(),
    }).eq("id", id).then(() => {}, () => {});

    if (wasWaitingHost) {
      // 待機中に閉じた部屋はすぐ削除。ただしゲスト入室と競合したら
      // 削除せず離脱として伝え、部屋を再利用できない状態にする
      supabase.from("rooms").delete()
        .eq("id", id).eq("status", "waiting").select("id")
        .then(({ data }) => { if (!data || data.length === 0) markLeft(); }, markLeft);
    } else if (finished) {
      setTimeout(() => {
        supabase.from("rooms").delete().eq("id", id).then(() => {}, () => {});
      }, 5000);
    } else {
      // 対戦中の離脱は相手に即時伝え、部屋を再利用できない状態にする
      markLeft();
    }
  }

  useEffect(() => {
    const t = setInterval(() => {
      const since = absentSinceRef.current;
      setAbsentSec(statusRef.current === "playing" && since ? Math.floor((Date.now() - since) / 1000) : 0);
    }, 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    async function onVisible() {
      if (document.visibilityState !== "visible" || !roomIdRef.current) return;
      channelRef.current?.track?.({ at: Date.now() });
      const { data } = await supabase.from("rooms")
        .select("state, updated_by, status").eq("id", roomIdRef.current).single();
      if (data) applyIncoming(data);
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  useEffect(() => {
    return () => { if (channelRef.current) supabase.removeChannel(channelRef.current); };
  }, []);

  return {
    roomId, inputRoomId, setInputRoomId,
    pvpRole, pvpStatus, error, absentSec,
    createRoom, joinRoom, pushState, leaveRoom,
  };
}
