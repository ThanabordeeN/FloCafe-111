import { processReceiptLogoFile } from '@/lib/printer/logo-processor';

const SAMPLE_111_MARK = `<svg xmlns="http://www.w3.org/2000/svg" width="368" height="208" viewBox="0 0 368 208"><path fill="#171717" d="M96 37h36v134H96zM166 37h36v134h-36zM236 37h36v134h-36z"/></svg>`;

export function process111SampleMark() {
  return processReceiptLogoFile(
    new File([SAMPLE_111_MARK], '111-sample-receipt-mark.svg', { type: 'image/svg+xml' }),
  );
}
