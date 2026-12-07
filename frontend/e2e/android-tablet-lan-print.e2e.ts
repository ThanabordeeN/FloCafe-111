import { expect, test } from '@playwright/test';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';

test.use({
  viewport: { width: 800, height: 1280 },
  screen: { width: 800, height: 1280 },
  deviceScaleFactor: 1.5,
  isMobile: true,
  hasTouch: true,
  serviceWorkers: 'block',
});

const auth = {
  Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
};

for (const [width, columns] of [
  ['58mm', 32],
  ['80mm', 48],
] as const) {
  test(`Android-size touch checkout dispatches a ${width} receipt by LAN without WAN`, async ({
    page,
    context,
  }) => {
    const businessRes = await page.request.get(`${BASE}/api/settings/business`, { headers: auth });
    expect(businessRes.ok()).toBeTruthy();
    const originalBusiness = await businessRes.json();
    const methods = await page.request.get(`${BASE}/api/printers`, { headers: auth });
    expect(methods.ok()).toBeTruthy();
    const originalDefault = (await methods.json()).printers.find(
      (p: { id: string; is_default: boolean }) => p.is_default,
    )?.id;
    let testPrinterId: string | undefined;

    const jobs: Buffer[] = [];
    const printer = createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on('data', (buffer) =>
        chunks.push(typeof buffer === 'string' ? Buffer.from(buffer) : buffer),
      );
      socket.on('end', () => jobs.push(Buffer.concat(chunks)));
      socket.on('error', () => socket.destroy());
    });
    await new Promise<void>((resolve, reject) => {
      printer.once('error', reject);
      printer.listen(0, '127.0.0.1', resolve);
    });

    try {
      const updated = await page.request.put(`${BASE}/api/settings/business`, {
        headers: auth,
        data: { ...originalBusiness, billing_type: 'prepaid', tables_required: false },
      });
      expect(updated.ok()).toBeTruthy();
      const created = await page.request.post(`${BASE}/api/printers`, {
        headers: auth,
        data: {
          name: `Android-test ${width}`,
          connection_type: 'network',
          ip_address: '127.0.0.1',
          port: (printer.address() as AddressInfo).port,
          paper_width: `cols-${columns}`,
          is_default: true,
        },
      });
      expect(created.ok()).toBeTruthy();
      testPrinterId = (await created.json()).printer.id;
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        return url.origin === new URL(BASE).origin ||
          url.protocol === 'data:' ||
          url.protocol === 'blob:'
          ? route.continue()
          : route.abort();
      });
      await page.addInitScript(() => {
        const pos = JSON.parse(localStorage.getItem('pos-settings') || '{"state":{},"version":6}');
        pos.state.autoPrintBill = false;
        localStorage.setItem('pos-settings', JSON.stringify(pos));
        localStorage.setItem(
          'flo-printer-settings',
          JSON.stringify({ state: { printMethod: 'escpos' }, version: 1 }),
        );
      });

      await page.goto(`${BASE}/auth/login`);
      await page.locator('#email').fill('manager@flo.local');
      await page.locator('#password').fill(E2E_PASSWORD);
      await page.locator('button[type="submit"]').tap();
      await page.waitForURL('**/pos/**');
      await setLanguage(page, 'en');
      await page.goto(`${BASE}/pos`);
      await page.getByTestId('pos-product-card').first().tap();
      const addToCart = page.getByRole('button', { name: /Add to Cart/ });
      if (await addToCart.count()) await addToCart.tap();
      await page.getByRole('button', { name: 'Place Order', exact: true }).tap();
      const checkout = page.getByTestId('prepaid-checkout-modal');
      await checkout.getByRole('button', { name: 'Cash', exact: true }).tap();
      await checkout.getByRole('button', { name: 'Exact due', exact: true }).tap();
      await checkout.getByRole('button', { name: /Confirm Payment/ }).tap();
      await expect(checkout.getByText('Payment recorded!', { exact: true })).toBeVisible();
      expect(jobs).toHaveLength(0);

      const print = checkout.getByTestId('completion-print-receipt-btn');
      const printTwice: number[] = [];
      for (const jobCount of [1, 2]) {
        const [posted] = await Promise.all([
          page.waitForResponse(
            (r) =>
              new URL(r.url()).pathname === '/api/printers/print-bill' &&
              r.request().method() === 'POST',
          ),
          print.tap(),
        ]);
        expect(posted.ok(), posted.ok() ? undefined : await posted.text()).toBeTruthy();
        printTwice.push(posted.request().postDataJSON().billId);
        await expect.poll(() => jobs.length).toBe(jobCount);
      }
      expect(printTwice[0]).toBeGreaterThan(0);
      expect(printTwice[1]).toBe(printTwice[0]);
      expect(jobs.every((job) => job.length > 100)).toBeTruthy();
      expect(jobs[0]).toEqual(jobs[1]);
      const preview = await page.request.post(`${BASE}/api/printers/print-bill`, {
        headers: auth,
        data: { billId: printTwice[0], preview: true },
      });
      expect(preview.ok()).toBeTruthy();
      expect((await preview.json()).columns).toBe(columns);
      expect(jobs).toHaveLength(2);
    } finally {
      await new Promise<void>((resolve) => printer.close(() => resolve()));
      const restored = await page.request.put(`${BASE}/api/settings/business`, {
        headers: auth,
        data: originalBusiness,
      });
      expect(restored.ok()).toBeTruthy();
      if (originalDefault && testPrinterId) {
        const restoreDefault = await page.request.put(`${BASE}/api/printers/${originalDefault}`, {
          headers: auth,
          data: { is_default: true },
        });
        expect(restoreDefault.ok()).toBeTruthy();
        expect(
          (
            await page.request.delete(`${BASE}/api/printers/${testPrinterId}`, {
              headers: auth,
            })
          ).ok(),
        ).toBeTruthy();
      }
    }
  });
}
