const CUT_SUFFIXES = [
  [0x1d, 0x56, 0x42, 0x00],
  [0x1d, 0x56, 0x41, 0x00],
  [0x1d, 0x56, 0x00],
  [0x1d, 0x56, 0x01],
  [0x1d, 0x56, 0x30],
  [0x1d, 0x56, 0x31],
];

const URL_PATTERN = /^[\x21-\x7e]+$/;
export function validReceiptClaimUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 320 || !URL_PATTERN.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      /^#claim=[A-Za-z0-9_-]{43}$/.test(url.hash)
    );
  } catch {
    return false;
  }
}

/** Preserve the financial receipt and its exact cut command; never print after an unknown cut. */
export function insertReceiptClaimBeforeCut(receipt: Uint8Array, block: Uint8Array): Uint8Array {
  if (!receipt.length || !block.length) return receipt;
  let end = receipt.length;
  // The WebUSB encoder appends LF/CR after its cutter command.
  while (
    end > Math.max(0, receipt.length - 4) &&
    (receipt[end - 1] === 0x0a || receipt[end - 1] === 0x0d)
  )
    end--;
  const cut = CUT_SUFFIXES.find(
    (suffix) =>
      end >= suffix.length &&
      suffix.every((byte, index) => receipt[end - suffix.length + index] === byte),
  );
  if (!cut) return receipt;
  let cutOffset = end - cut.length;
  if (cutOffset >= 3 && receipt[cutOffset - 3] === 0x1b && receipt[cutOffset - 2] === 0x64)
    cutOffset -= 3;
  const result = new Uint8Array(receipt.length + block.length + 3);
  result.set(receipt.subarray(0, cutOffset));
  result.set(block, cutOffset);
  result.set([0x1b, 0x64, 0x03], cutOffset + block.length);
  result.set(receipt.subarray(cutOffset), cutOffset + block.length + 3);
  return result;
}
