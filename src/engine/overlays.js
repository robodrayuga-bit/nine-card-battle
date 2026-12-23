// ============ オリジナルデッキ（名前・イラストの上書き） ============
// カードの性能・効果・コストは一切変えず、表示名とイラストだけを
// デッキごとに上書きする。設定がなければ初期（公式）のまま。
// 上書きはカードIDをキーにした { [cardId]: { name?, image? } } 形式で、
// ステータス等のフィールドは受け付けない（改竄・封印回避の防止）。

export const OVERLAY_NAME_MAX = 20;
export const OVERLAY_IMAGE_MAX = 60 * 1024;        // dataURL 1枚あたりの上限（文字数）
export const OVERLAY_TOTAL_MAX = 1024 * 1024;      // 1プレイヤー分の合計上限
export const OVERLAY_COUNT_MAX = 30;               // 種類数の上限

const IMAGE_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export function sanitizeOverlayName(name) {
  if (typeof name !== "string") return null;
  // 制御文字を除去し、前後の空白を落とす
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, OVERLAY_NAME_MAX);
}

export function isValidOverlayImage(image) {
  return typeof image === "string"
    && image.length <= OVERLAY_IMAGE_MAX
    && IMAGE_RE.test(image);
}

// 相手から受け取った上書きを検証・浄化する。不正な項目は落とす。
export function sanitizeOverlays(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  let total = 0;
  for (const [id, v] of Object.entries(raw)) {
    if (Object.keys(out).length >= OVERLAY_COUNT_MAX) break;
    if (!v || typeof v !== "object") continue;
    const entry = {};
    const name = sanitizeOverlayName(v.name);
    if (name) entry.name = name;
    if (isValidOverlayImage(v.image)) {
      if (total + v.image.length > OVERLAY_TOTAL_MAX) continue;
      total += v.image.length;
      entry.image = v.image;
    }
    if (entry.name || entry.image) out[String(id)] = entry;
  }
  return out;
}

// 両陣営分を浄化する。state.overlays = { blue: {...}, red: {...} }
export function sanitizeBattleOverlays(raw) {
  return {
    blue: sanitizeOverlays(raw?.blue),
    red: sanitizeOverlays(raw?.red),
  };
}

// 受信状態では画像が省略されることがある（毎回送らないため）。
// 画像が無い項目は前回受信した画像で補う。
export function mergeOverlayImages(prev, next) {
  const merged = sanitizeBattleOverlays(next);
  for (const side of ["blue", "red"]) {
    for (const [id, entry] of Object.entries(merged[side])) {
      if (!entry.image && prev?.[side]?.[id]?.image) {
        entry.image = prev[side][id].image;
      }
    }
    // 名前だけ送られてきた場合に備え、前回にあって今回に無い項目は残さない
    // （相手がリセットした可能性があるため、項目自体は next を正とする）
  }
  return merged;
}

// カード（または場のユニット）に上書きを適用した表示用コピーを返す。
// 元の名前は baseName に残し、長押し拡大で確認できるようにする。
export function applyOverlay(card, overlays) {
  if (!card) return card;
  const ov = overlays?.[card.cardId ?? card.id];
  if (!ov || (!ov.name && !ov.image)) return card;
  return {
    ...card,
    name: ov.name || card.name,
    image: ov.image || card.image,
    baseName: ov.name && ov.name !== card.name ? card.name : (card.baseName || null),
  };
}

// 画像ファイルを中央クロップ＋縮小して小さい dataURL にする（ブラウザ用）。
// 256x256・JPEG品質0.8から始め、上限を超えたら段階的に落とす。
export async function compressImageFile(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  let img = bitmap;
  if (!img) {
    img = await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const el = new Image();
      el.onload = () => { URL.revokeObjectURL(url); resolve(el); };
      el.onerror = e => { URL.revokeObjectURL(url); reject(e); };
      el.src = url;
    });
  }
  const srcW = img.width, srcH = img.height;
  const side = Math.min(srcW, srcH);
  const sx = (srcW - side) / 2, sy = (srcH - side) / 2;
  for (const [size, quality] of [[256, 0.8], [192, 0.75], [128, 0.7], [96, 0.6]]) {
    const canvas = document.createElement("canvas");
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    if (dataUrl.length <= OVERLAY_IMAGE_MAX) return dataUrl;
  }
  throw new Error("画像が大きすぎます");
}
