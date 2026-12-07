import QRCode from 'qrcode';
import { DEFAULT_TABLE_QR_DESIGN } from '../../shared/table-qr';
import { validReceiptClaimUrl } from '../../shared/print/receipt-claim';
import { qrRasterBytes } from './document-table-qr';

export function receiptClaimRasterBlock(url: unknown, printableDots: number): Buffer | null {
  if (!validReceiptClaimUrl(url) || ![384, 432, 480, 576].includes(printableDots)) return null;
  try {
    const raster = qrRasterBytes(
      {
        design: DEFAULT_TABLE_QR_DESIGN,
        storeName: '',
        tableName: '',
        url,
        language: 'en',
      },
      printableDots,
    );
    return Buffer.concat([
      Buffer.from([0x1b, 0x21, 0x00, 0x1b, 0x45, 0x00, 0x1b, 0x61, 0x01]),
      Buffer.from('\nScan to earn points\n', 'ascii'),
      Buffer.from([0x1b, 0x61, 0x00]),
      Buffer.from(raster.bytes),
    ]);
  } catch {
    return null;
  }
}

export async function receiptClaimPng(url: unknown): Promise<string | null> {
  if (!validReceiptClaimUrl(url)) return null;
  try {
    return await QRCode.toDataURL(url, { margin: 4, width: 240, errorCorrectionLevel: 'M' });
  } catch {
    return null;
  }
}
