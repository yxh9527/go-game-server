import { browserFunctionSource } from "./browser-function-source";

// Proof entries (including each card's ciphertext and disclosure) are in deal
// order. Only the complete-deck grid needs the coordinates before the cut.
function verificationLayout(
  data: { roomConfig?: string; pokerList?: { pokerInfo?: string }[] },
  roomType: number,
) {
  const rows = data.pokerList || [];
  const length = rows.length;
  const shoeSize = roomType === 31 ? 312 : length;
  let cut = 0;
  let stop = -1;
  try {
    cut = Number(JSON.parse(data.roomConfig || "{}").cutCardIndex);
    if ([31, 58, 60].includes(roomType)) {
      const pos = JSON.parse(rows[0]?.pokerInfo || "{}").cutPos;
      if (Number.isInteger(pos) && pos >= 0 && pos <= length) stop = pos;
    }
  } catch {
    cut = 0;
  }
  if (!length || !Number.isInteger(cut) || cut <= 0 || cut >= shoeSize)
    return { offset: 0, boundary: 0 };

  // Blackjack records only the remaining shoe. Both views pad the consumed
  // prefix with backs. A stop marker occupies a UI cell but is not a card.
  const size = shoeSize + Number(stop >= 0);
  const shift = (cut + shoeSize - length) % shoeSize;
  const offset = shift + Number(stop >= 0 && stop + shift > shoeSize);
  const first = length % shoeSize;
  const boundary = (first + Number(stop >= 0 && stop <= first) + offset) % size;
  return { offset, boundary };
}

export const verificationLayoutSource = browserFunctionSource(verificationLayout);
