import { useState, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase.js';

function generateRoomId() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

export function usePVP(onStateUpdate) {
  const [roomId, setRoomId] = useState("");
  const [inputRoomId, setInputRoomId] = useState("");
  const [pvpRole, setPvpRole] = useState(null);
  const [pvpStatus, setPvpStatus] = useState("idle");
  const [error, setError] = useState("");
  const channelRef = useRef(null);
  const roleRef = useRef(null);
  const roomRef = useRef("");
  const busyRef = useRef(false);
  const onStateUpdateRef = useRef(onStateUpdate);
  onStateUpdateRef.current = onStateUpdate;

  // 購読が確立してから resolve する（入室/初手の更新を取りこぼさないため）
  function subscribeToRoom(id) {
    if (channelRef.current) channelRef.current.unsubscribe();
    return new Promise(resolve => {
      let settled = false;
      const done = ok => { if (!settled) { settled = true; resolve(ok); } };
      const timer = setTimeout(() => done(false), 5000);
      channelRef.current = supabase
        .channel("room-" + id)
        .on("postgres_changes", {
          event: "UPDATE",
          schema: "public",
          table: "rooms",
          filter: `id=eq.${id}`,
        }, payload => {
          const row = payload.new;
          const currentRole = roleRef.current;
          if (!currentRole) return;
          if (row.status === "left" && row.updated_by !== currentRole) {
            setPvpStatus("opponent_left");
            setError("相手が対戦を離脱しました");
            return;
          }
          if (currentRole === "host" && row.status === "ready") {
            setPvpStatus("playing");
          }
          if (row.state && row.updated_by !== currentRole) {
            onStateUpdateRef.current(row.state, row.status);
          }
        })
        .subscribe(status => {
          if (status === "SUBSCRIBED") { clearTimeout(timer); done(true); }
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") { clearTimeout(timer); done(false); }
        });
    });
  }

  async function createRoom(initialState) {
    if (busyRef.current) return null;
    busyRef.current = true;
    try {
      setError("");
      for (let attempt = 0; attempt < 5; attempt++) {
        const id = generateRoomId();
        roleRef.current = "host";
        roomRef.current = id;
        await subscribeToRoom(id); // insert前に購読し、ゲスト入室を取りこぼさない
        const { error: err } = await supabase.from("rooms").insert({
          id,
          state: initialState,
          host_id: "host",
          status: "waiting",
          updated_by: "host",
        });
        if (!err) {
          setRoomId(id);
          setPvpRole("host");
          setPvpStatus("waiting");
          return id;
        }
        // ルームID衝突なら別のIDで再試行
        if (err.code !== "23505") break;
      }
      roleRef.current = null;
      roomRef.current = "";
      if (channelRef.current) channelRef.current.unsubscribe();
      setError("部屋の作成に失敗しました");
      return null;
    } finally {
      busyRef.current = false;
    }
  }

  // buildGuestState(state) でゲスト側デッキ/発電機を反映した初期状態を作れる
  async function joinRoom(id, buildGuestState) {
    if (busyRef.current) return null;
    busyRef.current = true;
    try {
      setError("");
      const roomKey = (id || "").trim().toUpperCase();
      if (!roomKey) { setError("ルームIDを入力してください"); return null; }
      const { data, error: err } = await supabase
        .from("rooms").select("*").eq("id", roomKey).single();
      if (err || !data) { setError("部屋が見つかりません"); return null; }
      if (data.status !== "waiting") { setError("この部屋はすでに満員です"); return null; }

      roleRef.current = "guest";
      roomRef.current = roomKey;
      await subscribeToRoom(roomKey); // 入室前に購読し、ホストの初手を取りこぼさない

      const guestState = buildGuestState ? buildGuestState(data.state) : data.state;
      // status='waiting' の場合のみ更新（2人が同時に入室できないように）
      const { data: updated, error: err2 } = await supabase
        .from("rooms").update({
          guest_id: "guest",
          status: "ready",
          state: guestState,
          updated_by: "guest",
        }).eq("id", roomKey).eq("status", "waiting").select();
      if (err2 || !updated || updated.length === 0) {
        roleRef.current = null;
        roomRef.current = "";
        if (channelRef.current) channelRef.current.unsubscribe();
        setError("この部屋はすでに満員です");
        return null;
      }

      setRoomId(roomKey);
      setPvpRole("guest");
      setPvpStatus("playing");

      // 購読開始直後にホストが進めていた場合に備え、最新状態を取り直す
      const { data: latest } = await supabase
        .from("rooms").select("*").eq("id", roomKey).single();
      return latest?.state || guestState;
    } finally {
      busyRef.current = false;
    }
  }

  async function pushState(state) {
    const id = roomRef.current;
    if (!id || !roleRef.current) return false;
    const { error: err } = await supabase.from("rooms").update({
      state,
      updated_by: roleRef.current,
      updated_at: new Date().toISOString(),
    }).eq("id", id).neq("status", "left");
    if (err) {
      setError("対戦状態の送信に失敗しました");
      return false;
    }
    return true;
  }

  async function leaveRoom() {
    const id = roomRef.current;
    const role = roleRef.current;
    if (channelRef.current) channelRef.current.unsubscribe();
    channelRef.current = null;
    roomRef.current = "";
    roleRef.current = null;
    setRoomId(""); setPvpRole(null);
    setPvpStatus("idle"); setError("");
    if (id && role) {
      // 相手に離脱を伝え、部屋を再利用できない状態にする
      await supabase.from("rooms").update({
        status: "left",
        updated_by: role,
        updated_at: new Date().toISOString(),
      }).eq("id", id);
    }
  }

  useEffect(() => {
    return () => { if (channelRef.current) channelRef.current.unsubscribe(); };
  }, []);

  return {
    roomId, inputRoomId, setInputRoomId,
    pvpRole, pvpStatus, error,
    createRoom, joinRoom, pushState, leaveRoom,
  };
}
