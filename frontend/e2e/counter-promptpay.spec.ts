import { expect, test } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';

for (const mode of ['prepaid', 'postpaid'] as const) {
  test(`counter PromptPay displays the exact tender without paying the bill (${mode})`, async ({
    page,
  }) => {
    const headers = { Authorization: `Bearer ${getE2eToken()}` };
    const businessRes = await page.request.get(`${BASE}/api/settings/business`, { headers });
    expect(businessRes.ok()).toBeTruthy();
    const business = await businessRes.json();
    const config = `${BASE}/api/payment-methods/counter-promptpay`;
    const original = await page.request.get(config, { headers });
    expect(original.ok()).toBeTruthy();
    const originalConfig = (await original.json()).config;
    const name = `PromptPay QA ${mode}`;
    let createdId: number | null = null;
    try {
      const businessSave = await page.request.put(`${BASE}/api/settings/business`, {
        headers,
        data: { ...business, billing_type: mode, tables_required: false },
      });
      expect(businessSave.ok()).toBeTruthy();
      const created = await page.request.post(`${BASE}/api/payment-methods`, {
        headers,
        data: { name },
      });
      expect(created.status()).toBe(201);
      const id = Number((await created.json()).payment_method.id);
      createdId = id;
      const enabled = await page.request.put(config, {
        headers,
        data: { config: { methodId: id, phone: '0812345678' } },
      });
      expect(enabled.ok()).toBeTruthy();
      await page.goto(`${BASE}/auth/login`);
      await page.locator('#email').fill('owner@flo.local');
      await page.locator('#password').fill(E2E_PASSWORD);
      await page.locator('button[type="submit"]').click();
      await page.waitForURL('**/pos/**');
      await setLanguage(page, 'en');
      if (mode === 'prepaid') {
        await page.goto(`${BASE}/pos`);
        await page.getByTestId('pos-product-card').first().click();
        await page.getByRole('button', { name: /Place Order/i }).click();
        await expect(page.getByTestId('prepaid-checkout-summary')).toBeVisible();
      } else {
        const listRes = await page.request.get(`${BASE}/api/products`, { headers });
        const list = await listRes.json();
        const product = (list.products || list)[0];
        const res = await page.request.post(`${BASE}/api/orders`, {
          headers: { ...headers, 'Idempotency-Key': `promptpay-qa-${Date.now()}` },
          data: { type: 'takeaway', items: [{ product_id: product.id, quantity: 1 }] },
        });
        expect(res.ok()).toBeTruthy();
        const { order } = await res.json();
        await page.goto(`${BASE}/orders`);
        await page.getByRole('button').filter({ hasText: order.order_number }).first().click();
        await page
          .getByRole('button', { name: /Checkout|Take Payment/ })
          .first()
          .click();
        await expect(page.getByRole('heading', { name: 'Payment', exact: true })).toBeVisible();
      }
      const input = page.getByRole('spinbutton', { name: `${name} amount` });
      await expect(input).toBeVisible();
      const response = page.waitForResponse(
        (r) =>
          r.url().includes('counter-promptpay/qr') &&
          new URL(r.url()).searchParams.get('satang') === '125',
      );
      await input.fill('1.25');
      expect((await response).ok()).toBeTruthy();
      const qr = page.getByRole('img', { name: 'Scan to pay with PromptPay' });
      await expect(qr).toBeVisible();
      await expect(qr).toHaveAttribute('src', /^data:image\/png;base64,/);
      await expect(
        page.getByText('Check that the transfer arrived before confirming payment.'),
      ).toBeVisible();
      await expect(page.getByTestId('checkout-status-strip')).not.toContainText(/\bPaid\b/);
      await input.fill('0');
      await expect(qr).toHaveCount(0);
    } finally {
      await page.request.put(config, { headers, data: { config: originalConfig ?? null } });
      if (createdId !== null)
        await page.request.delete(`${BASE}/api/payment-methods/${createdId}`, { headers });
      await page.request.put(`${BASE}/api/settings/business`, { headers, data: business });
    }
  });
}
