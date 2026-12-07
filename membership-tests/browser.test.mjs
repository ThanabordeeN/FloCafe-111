import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(new URL('../frontend/package.json', import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '@playwright/test');
const asset = (path) => new URL('../membership-web/' + path, import.meta.url);
const claim = 'receipt_test_Aabcdefghijklmnop';
const sdk = `window.liff = {
  async init() {},
  isInClient: () => false,
  isLoggedIn: () => sessionStorage.getItem('sim_login') === 'yes',
  getIDToken: () => 'synthetic-id-token',
  logout: () => sessionStorage.removeItem('sim_login'),
  login: ({redirectUri}) => {
    sessionStorage.setItem('sim_login', 'yes');
    window.location.assign(redirectUri);
  },
};`;

test('LINE login preserves receipt, QR points arrive from backend once, redeem waits for cashier', async (t) => {
  const received = [];
  let member = null;
  let retryClaim = true;
  const files = new Map([
    ['/', ['text/html', 'index.html']],
    ['/styles.css', ['text/css', 'styles.css']],
    ['/app.mjs', ['text/javascript', 'app.mjs']],
    ['/contract.mjs', ['text/javascript', 'contract.mjs']],
  ]);
  const json = (res, data, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/config.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end('window.FLOCAFE_MEMBER_CONFIG={liffId:"123456-abcdef"};');
    }
    if (files.has(pathname)) {
      const [type, file] = files.get(pathname);
      res.writeHead(200, { 'content-type': type, 'referrer-policy': 'no-referrer' });
      return res.end(await readFile(asset(file)));
    }
    if (!pathname.startsWith('/v1/membership/')) {
      res.writeHead(404);
      return res.end();
    }
    if (req.headers.authorization !== 'Bearer synthetic-id-token') return json(res, { error: 'invalid_line_token' }, 401);
    const requestBody = [];
    for await (const chunk of req) requestBody.push(chunk);
    const data = requestBody.length ? JSON.parse(Buffer.concat(requestBody)) : null;
    received.push([pathname, data]);
    if (pathname.endsWith('/me')) return json(res, { member });
    if (pathname.endsWith('/enroll')) {
      member = { name: data.name, points: 0 };
      return json(res, { member });
    }
    if (pathname.endsWith('/claims')) {
      if (retryClaim) {
        retryClaim = false;
        return json(res, { error: 'offline' }, 503);
      }
      member.points = 10;
      return json(res, { status: 'claimed', pointsEarned: 10, points: 10 });
    }
    if (pathname.endsWith('/redeem-codes')) {
      return json(res, { code: '111-TEST4', expiresAt: '2099-01-01T08:00:00+07:00', points: data.points });
    }
    return json(res, {}, 404);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH && { executablePath: process.env.CHROMIUM_PATH }) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 750 } });
  await page.route('https://static.line-scdn.net/liff/edge/2/sdk.js', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: sdk }));
  await page.goto(origin + '/#claim=' + claim);
  await page.getByRole('button', { name: 'เข้าสู่ระบบด้วย LINE' }).waitFor();
  assert.equal(received.length, 0);
  assert.equal(page.url(), origin + '/');
  await page.getByRole('button', { name: 'เข้าสู่ระบบด้วย LINE' }).click();
  await page.getByLabel('ชื่อที่ใช้ในร้าน').fill('สมาชิก 111 ทดสอบ');
  await page.getByRole('button', { name: 'สมัครสมาชิกใหม่' }).click();
  await page.locator('#points').waitFor();
  await page.getByRole('button', { name: 'รับแต้มจากใบเสร็จนี้' }).click();
  await page.getByText('ระบบยังไม่ได้ยืนยัน', { exact: false }).waitFor();
  assert.equal(await page.locator('#points').textContent(), '0');
  await page.getByRole('button', { name: 'รับแต้มจากใบเสร็จนี้' }).click();
  await page.getByText('ได้รับ 10 แต้มแล้ว').waitFor();
  assert.equal(await page.locator('#points').textContent(), '10');
  assert.deepEqual(received.filter(([path]) => path.endsWith('/claims')).map(([, data]) => data), [
    { token: claim }, { token: claim },
  ]);
  assert.equal(await page.locator('#claim').isVisible(), false);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('111.members.pending-claim')), null);
  await page.getByLabel('จำนวนแต้มที่จะใช้').fill('5');
  await page.getByRole('button', { name: 'สร้างรหัสแลกแต้ม' }).click();
  await page.getByText('111-TEST4').waitFor();
  assert.equal(await page.locator('#points').textContent(), '10');
  assert.deepEqual(received.find(([path]) => path.endsWith('/redeem-codes'))[1], { points: 5 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  assert.equal(await page.evaluate(() => JSON.stringify(sessionStorage).includes('synthetic-id-token')), false);
});
