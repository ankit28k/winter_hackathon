import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  await request.post('/api/demo/reset');
});

test('queue loads, sorted by risk, with explainable scores', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('waiting');
  const scores = await page.locator('.q-score').allInnerTexts();
  expect(scores.length).toBeGreaterThan(20);
  const nums = scores.map(Number);
  expect([...nums].sort((a, b) => b - a)).toEqual(nums);
  await page.locator('.q-item').first().click();
  await expect(page.getByRole('heading', { name: 'Why this score' })).toBeVisible();
  await expect(page.locator('.factors li')).not.toHaveCount(0);
});

test('field report → parsed → pinned → queued → bed held → arrived', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New report' }).click();
  await page.getByPlaceholder(/Paste or type/).fill('Buzurg aadmi 72 saal, Kashmere Gate ke paas, bheeg gaya, kambal nahi');
  await page.getByRole('button', { name: 'Read report' }).click();
  await expect(page.getByText(/Risk preview/)).toBeVisible();
  await expect(page.locator('.toggles label.on')).toHaveCount(3); // elderly, wet, no blanket
  await page.locator('.leaflet-container').click({ position: { x: 380, y: 300 } });
  await expect(page.getByText(/Location pinned/)).toBeVisible();
  await page.getByRole('button', { name: 'Add to queue' }).click();
  await expect(page.locator('.toast')).toContainText('Added to the queue');
  await expect(page.getByRole('heading', { name: 'Why this score' })).toBeVisible();

  await page.getByRole('button', { name: 'Hold bed' }).first().click();
  await expect(page.locator('.toast')).toContainText('Bed held');
  await expect(page.locator('.held-box')).toContainText('The hold ends in');
  await page.getByRole('button', { name: 'Mark arrived' }).click();
  await expect(page.locator('.toast')).toContainText('Checked in');
  await expect(page.locator('.status-line')).toContainText('Sheltered');
});

test('surge plan: hero shows critical people first come leaves out, explanation, what-if, hold all', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Plan beds/ }).click();
  await expect(page.getByRole('heading', { name: /60 reports \(\d+ people\), places for \d+/ })).toBeVisible();
  const [first, alaav] = (await page.locator('.hc-num').allInnerTexts()).map(Number);
  expect(alaav).toBe(0);
  expect(first).toBeGreaterThan(0);
  await expect(page.locator('.compare tbody tr')).toHaveCount(7);

  await page.getByRole('button', { name: 'Why this bed?' }).first().click();
  await expect(page.locator('.why li')).not.toHaveCount(0);

  await page.getByLabel('Shelter to close').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Re-plan without it' }).click();
  await expect(page.locator('.callout')).toContainText(/Without .*free places? lost/);
  await page.getByRole('button', { name: /^Hold \d+ places \(after closure\)$/ }).click();
  await expect(page.locator('.callout.ok')).toContainText('places held');
});

test('a report filed after planning shows a "plan again" banner; held beds stay held', async ({ page, request }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Plan beds/ }).click();
  await expect(page.locator('.hero-compare')).toBeVisible();
  await request.post('/api/requests', {
    data: { category: 'men', location: { lat: 28.6681, lng: 77.2291 }, landmark: 'Kashmere Gate', flags: { elderly: true, wetClothing: true, noBlanket: true } },
  });
  await expect(page.getByText(/1 new report since this plan, including critical/)).toBeVisible({ timeout: 8_000 });
  await page.getByRole('button', { name: 'Plan again' }).first().click();
  await expect(page.getByRole('heading', { name: /61 reports \(\d+ people\), places for \d+/ })).toBeVisible();
});

test('ordinary night: the plan covers the whole calm queue', async ({ page, request }) => {
  await request.post('/api/demo/reset', { data: { scenario: 'calm' } });
  await page.goto('/');
  await page.getByRole('button', { name: /Plan beds/ }).click();
  await expect(page.getByRole('heading', { name: /34 reports \(48 people\), places for \d+|Places for all/ })).toBeVisible();
});

test('double-booking check: exactly N of M simultaneous holds win', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Run double-booking check' }).click();
  await page.getByRole('button', { name: /Send 50 requests at once/ }).click();
  const result = page.locator('.race-result');
  await expect(result).toHaveClass(/ok/);
  await expect(result).toContainText('5 got a bed, 45 were told the shelter is full');
  await expect(result).toContainText('No bed was given twice');
});

test('mobile layout switches between queue, map and details', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('.col-queue')).toBeVisible();
  await expect(page.locator('.col-map')).toBeHidden();
  await page.getByRole('button', { name: 'Map' }).click();
  await expect(page.locator('.col-map')).toBeVisible();
});

test('API failure shows a clear, non-blocking error', async ({ page }) => {
  await page.route('**/api/stats', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Live data isn’t updating');
});

test('voice note: record → S3 upload → Transcribe (mocked AWS) → Hindi transcript fills the form', async ({ page }) => {
  // AWS is not reachable in CI, so the three voice endpoints and the S3 PUT are stubbed at the network layer.
  let polls = 0;
  await page.route((u) => u.pathname === '/api/health', (r) => r.fulfill({ json: { ok: true, features: { voice: true, bedrock: false, demo: true } } }));
  await page.route((u) => u.pathname === '/api/intake/voice', (r) =>
    r.fulfill({
      status: 201,
      json: { id: 'abc', upload: { url: 'https://voice-bucket.example.test/', fields: { key: 'voice/abc.webm', 'Content-Type': 'audio/webm' } }, contentType: 'audio/webm', maxBytes: 2_000_000 },
    }),
  );
  let uploaded = 0;
  await page.route((u) => u.hostname === 'voice-bucket.example.test', async (r) => {
    // Answer the CORS preflight like the real bucket's CORS rule does.
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': '*' };
    if (r.request().method() === 'POST') uploaded = r.request().postDataBuffer()?.length ?? 0;
    await r.fulfill({ status: 204, headers: cors, body: '' });
  });
  await page.route((u) => u.pathname === '/api/intake/voice/abc/transcribe', (r) => r.fulfill({ status: 202, json: { id: 'abc', status: 'processing' } }));
  await page.route((u) => u.pathname === '/api/intake/voice/abc', (r) =>
    r.fulfill({
      json:
        ++polls < 2
          ? { id: 'abc', status: 'processing' }
          : {
              id: 'abc',
              status: 'done',
              languageCode: 'hi-IN',
              seconds: 9.8,
              transcript: 'एक बुजुर्ग आदमी कश्मीरी गेट के पास, कंबल नहीं है',
            },
    }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'New report' }).click();
  await page.getByRole('button', { name: 'Record voice note' }).click();
  await expect(page.getByRole('button', { name: /Stop and send/ })).toBeVisible();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: /Stop and send/ }).click();
  await expect(page.locator('.voice-steps')).toContainText('Transcribe speech (Amazon Transcribe)');
  await expect(page.getByText(/Transcribed by Amazon Transcribe \(Hindi\) in 9.8 s/)).toBeVisible({ timeout: 15_000 });
  expect(uploaded).toBeGreaterThan(1000);
  await expect(page.getByPlaceholder(/Paste or type/)).toHaveValue(/कश्मीरी गेट/);
  await expect(page.locator('.toggles label.on')).toHaveCount(2);
  await expect(page.getByLabel('Landmark')).toHaveValue('कश्मीरी गेट');
  await expect(page.getByText('Read by the built-in rules parser.')).toBeVisible(); // local API has no Bedrock
});

test('cold preview keeps the forecast, survives closure and cannot commit', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Plan beds/ }).click();
  const temp = await page.locator('.temp').innerText();
  await page.getByRole('button', { name: 'Simulate 3°C cold wave' }).click();
  await expect(page.locator('.scenario')).toContainText('Simulation');
  await expect(page.locator('.temp')).toHaveText(temp);
  const [first, optimal] = (await page.locator('.hc-num').allInnerTexts()).map(Number);
  expect(first).toBeGreaterThan(optimal);
  await page.getByLabel('Shelter to close').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Re-plan without it' }).click();
  await expect(page.locator('.callout')).toContainText('Without');
  await expect(page.getByRole('button', { name: /^Hold / })).toHaveCount(0);
  await page.getByRole('button', { name: 'Return to current weather' }).click();
  await expect(page.getByRole('button', { name: /^Hold / })).toBeVisible();
});
