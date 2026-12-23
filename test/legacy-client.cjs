// Load the exact previous web assets offline. Only the API origin is replaced in memory.
const { withCluster } = require('./disposable.cjs');
const assert = require('node:assert/strict');
const { readFileSync, mkdirSync, mkdtempSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const paths = require('node:path');
const { pathToFileURL } = require('node:url');
const config = require('../release.config.json');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const dir = paths.resolve(process.argv[2], '../..');
const index = readFileSync(paths.join(dir, 'sha256.json'));
assert.equal(hash(index), config.previousPackage);
const sums = JSON.parse(index);
const frontend = paths.resolve(__dirname, '../../contractor-erp-frontend');
const { chromium } = createRequire(paths.join(frontend, 'package.json'))(
  '@playwright/test',
);
const web = 'http://127.0.0.1:4273';
withCluster(async (env) => {
  process.env = env;

  const { pdf } = await import(
    pathToFileURL(paths.join(frontend, 'tests/synthetic-pdf.mjs')).href
  );
  const data = require('../dist/config/typeorm.config').default;
  const { AppModule } = require('../dist/app.module');
  const { configureApi } = require('../dist/config/api.config');
  const { NestFactory } = require('@nestjs/core');
  const root = paths.resolve(__dirname, '../qa.local');
  mkdirSync(root, { recursive: true });
  const prior = process.cwd();
  process.chdir(mkdtempSync(paths.join(root, 'legacy-')));
  let browser, app;
  try {
    await data.initialize();
    try {
      await data.runMigrations();
    } finally {
      await data.destroy();
    }
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    configureApi(app);
    await app.listen(0, '127.0.0.1');
    let origin = await app.getUrl();
    let base = origin + '/api/v1/';
    let token;
    let clientVersion = config.previousVersion;
    async function call(path, data, method = data ? 'POST' : 'GET') {
      const form = data instanceof FormData;
      const r = await fetch(base + path, {
        method,
        headers: {
          'X-ERP-Client-Version': clientVersion,
          Authorization: 'Bearer ' + token,
          ...(!form && { 'Content-Type': 'application/json' }),
        },
        body: form ? data : JSON.stringify(data),
      });
      assert.ok(r.ok, path + ' ' + r.status);
      return r.json();
    }
    token = (
      await call('auth/login', {
        email: process.env.ADMIN_EMAIL,
        password: process.env.ADMIN_PASSWORD,
      })
    ).token;
    const n = 34350;
    const client =
      (await call('clients')).data[0] ??
      (await call('clients', { name: 'Demo ERP', rut: '11111111-1' }));
    const create = (sheet, net = 780000, date = '2026-12-01') =>
      call('projects', {
        sheet,
        client_id: client.id,
        title: 'Obra ' + sheet,
        date,
        total_net: net,
        details: [
          {
            item_number: 1,
            description: 'Labor',
            quantity: 1,
            unit_price: net,
            total: net,
          },
        ],
      });

    const sale = await create(n, 840336);
    await create(8, 100, '2025-12-31');
    await create(100, 100, '2025-12-01');
    await create(12, 100, '2026-01-01');
    for (const [order, expected] of [
      ['ASC', [8, 100]],
      ['DESC', [100, 8]],
    ]) {
      const result = await call('projects?month=12&year=2025&order=' + order);
      assert.deepEqual(
        result.data.map((r) => r.sheet),
        expected,
      );
    }
    console.log('Commercial month/year and numeric folio order OK');

    for (let i = 0; i < 3; i++) {
      const paid = i < 2,
        total = i === 0 ? 600000 : 200000,
        net = i === 0 ? 504202 : 168067;
      const row = await call('invoices', {
        project_id: sale.id,
        sii_number: n + i,
        issue_date: '2026-12-01',
        ...(paid ? { status: 'PAID', paid_at: '2026-12-10' } : {}),
        net_amount: net,
        iva_amount: total - net,
        total_amount: total,
      });
      const form = new FormData();
      form.append(
        'file',
        new Blob([pdf([['Invoice ' + (n + i)]])], { type: 'application/pdf' }),
        'invoice.pdf',
      );
      await call('files/invoices/' + row.id + '?expected_version=1', form);
    }
    const p = await call(
      'projects/' + sale.id,
      { status: 'COMPLETED', expected_version: 1 },
      'PATCH',
    );

    assert.equal(p.progress.invoiced, 1000000);
    assert.equal(p.progress.paid, 800000);
    assert.equal(p.progress.pending_payment, 200000);
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({
      viewport: { width: 1640, height: 980 },
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(6000);
    page.on('dialog', (d) => d.accept());
    await page.addInitScript(
      (t) => localStorage.setItem('erp_token', t),
      token,
    );

    const writes = [];
    const routeOffline = async (route) => {
      const url = route.request().url();
      if (url.startsWith(web + '/api/v1/')) {
        assert.equal(
          route.request().headers()['x-erp-client-version'],
          config.previousVersion,
        );
        if (['PATCH', 'POST', 'DELETE'].includes(route.request().method()))
          writes.push(url);
        return route.fulfill({
          response: await route.fetch({
            url: url.replace(web, origin),
            maxRedirects: 0,
          }),
        });
      }
      if (!url.startsWith(web + '/')) return route.abort();
      let pathname = new URL(url).pathname;
      if (pathname.startsWith('/folios')) pathname = '/index.html';
      const key = 'site' + pathname;
      if (!sums[key]) return route.abort();
      let body = readFileSync(dir + '/' + key);
      assert.equal(hash(body), sums[key]);
      if (key.endsWith('.js'))
        body = Buffer.from(
          body
            .toString()
            .replaceAll(
              /https:\/\/contractor-erp-api-[^/]+\.run\.app\/api\/v1/g,
              web + '/api/v1',
            ),
        );
      return route.fulfill({
        body,
        contentType: key.endsWith('.js')
          ? 'application/javascript'
          : key.endsWith('.css')
            ? 'text/css'
            : 'text/html',
      });
    };
    await page.route('**/*', routeOffline);
    await page.goto(web + '/folios/detalle/' + n);
    const plan = page
      .locator('section')
      .filter({ has: page.getByText('Plan de pagos con IVA', { exact: true }) })
      .last();

    const shown = await plan.innerText();
    assert.equal(shown.match(/Factura N/g)?.length, 3);
    assert.match(shown, /Facturado \$1\.000\.000/);
    assert.match(shown, /Cobrado \$800\.000/);
    assert.deepEqual(writes, []);
    for (const { path, body, method } of [
      {
        path: 'projects/' + sale.id,
        body: {
          status: 'PAID',
          expected_version: 2,
          work_completed_confirmation: true,
        },
        method: 'PATCH',
      },
      {
        path: 'invoices',
        body: {
          project_id: sale.id,
          sii_number: n + 3,
          issue_date: '2026-12-01',
          net_amount: 100,
          iva_amount: 19,
          total_amount: 119,
        },
        method: 'POST',
      },
    ]) {
      const response = await fetch(base + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      assert.equal(response.status, method === 'PATCH' ? 400 : 409);
      assert.equal(
        (await response.json()).code,
        method === 'PATCH' ? 'UNPAID_INVOICE' : 'BILLING_EXCESS',
      );
    }
    const unchanged = await call('projects/' + n);
    assert.equal(unchanged.status, 'COMPLETED');
    assert.equal(unchanged.invoices.length, 3);
    assert.equal(unchanged.progress.invoiced, 1000000);
    console.log(
      '0.2.4 shows all 3 invoices. Unpaid closure and unapproved excess blocked.',
    );
    const other = await call('auth/register', {
      email: 'second@example.org',
      password: 'Synthetic023',
      full_name: 'Second Operator',
    });
    await page.context().close();
    assert.equal(browser.contexts().length, 0);
    const pc = await browser.newPage({ serviceWorkers: 'block' });
    pc.setDefaultTimeout(8000);
    pc.on('dialog', (dialog) => dialog.accept());
    await pc.route('**/*', routeOffline);
    await pc.addInitScript((t) => localStorage.setItem('erp_token', t), token);
    await pc.goto(web + '/folios/detalle/' + n);
    await pc
      .getByRole('button', { name: 'Factura N.º ' + (n + 2), exact: true })
      .first()
      .click();
    await pc.locator('dialog input[type=file]').setInputFiles({
      name: 'replacement.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(pdf([['New invoice']])),
    });
    const replaced = pc.waitForResponse(
      (r) =>
        r.url().includes('/files/invoices/') && r.request().method() === 'POST',
    );
    await pc.getByRole('button', { name: 'Guardar cambios' }).click();
    const uploaded = await replaced;
    assert.equal(uploaded.status(), 201);
    const invoice = await uploaded.json();
    const checked = await call('projects/' + n);
    assert.deepEqual(checked.progress, unchanged.progress);
    assert.equal(
      checked.invoices.find((r) => r.id === invoice.id).pdf_path,
      invoice.url,
    );
    assert.ok(
      (await call('retired-documents')).data.some(
        (r) => r.source_id === invoice.id,
      ),
    );
    await pc.context().close();
    console.log(
      'Published 0.2.4 UI replaced invoice PDF without changing balances',
    );
    const { verifyClientGate } = await import(
      pathToFileURL(paths.join(frontend, 'scripts/verify-client.mjs')).href
    );
    const origins = ['https://tauri.localhost', 'http://tauri.localhost', web];
    const probe = () =>
      verifyClientGate(
        origin + '/api/v1',
        origins,
        config.targetVersion,
        config.minimumClientVersion,
      );
    await assert.rejects(probe());
    await app.close();
    process.env.ERP_MIN_CLIENT_VERSION = config.minimumClientVersion;
    clientVersion = config.targetVersion;
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
    });
    app.enableCors({ origin: origins, credentials: true });
    configureApi(app);
    await app.listen(0, '127.0.0.1');
    origin = await app.getUrl();
    base = origin + '/api/v1/';
    await probe();
    console.log('Both PCs offline. Gate and Windows CORS verified.');
    async function boot(saved) {
      const pc = await browser.newPage({ serviceWorkers: 'block' });
      pc.setDefaultTimeout(6500);
      pc.on('dialog', (dialog) => dialog.accept());
      await pc.route('**/*', routeOffline);
      await pc.addInitScript(
        ({ saved, version }) => {
          if (saved) localStorage.setItem('erp_token', saved);
          window.attempts = 0;
          window.__TAURI_INTERNALS__ = {
            transformCallback: () => 1,
            invoke: async (cmd) => {
              if (cmd === 'updates_enabled') return true;
              if (cmd === 'plugin:updater|check')
                return {
                  rid: 1,
                  currentVersion: '0.2.4',
                  version,
                  rawJson: {},
                };
              if (cmd === 'plugin:updater|download_and_install') {
                window.attempts++;
                throw Error('Synthetic bridge. No installer executed.');
              }
            },
          };
        },
        { saved, version: config.targetVersion },
      );
      await pc.goto(web + '/folios');
      if (!saved) await pc.locator('form').waitFor();
      else
        await pc
          .getByText('Actualización obligatoria', { exact: true })
          .waitFor();
      await pc
        .getByRole('button', { name: 'Actualizar a ' + config.targetVersion })
        .click();
      await pc.getByText(/No se pudo verificar/).waitFor();
      assert.equal(await pc.evaluate(() => window.attempts), 1);
      await pc.context().close();
    }
    const version = { 'X-ERP-Client-Version': config.targetVersion };
    async function expectUpgrade(method, path, body, headers) {
      const result = await fetch(base + path, {
        method,
        headers,
        body: JSON.stringify(body),
      });
      assert.equal(result.status, 426, path);
      assert.equal((await result.json()).minimum, config.minimumClientVersion);
    }
    for (const [i, jwt] of [token, other.token].entries()) {
      const auth = {
        Authorization: 'Bearer ' + jwt,
        'Content-Type': 'application/json',
      };
      await boot(jwt);
      for (const [method, path, body] of [
        ['GET', 'auth/check-status'],
        [
          'PATCH',
          'projects/' + sale.id,
          { status: 'PENDING', expected_version: 2 },
        ],
        [
          'PATCH',
          'projects/' + sale.id,
          { status: 'PAID', expected_version: 2 },
        ],
        ['POST', 'invoices', { project_id: sale.id }],
        ['DELETE', 'invoices/' + unchanged.invoices[0].id],
        ['POST', 'auth/login', {}],
      ]) {
        assert.ok(typeof path === 'string' && typeof method === 'string');
        await expectUpgrade(method, path, body, auth);
        await expectUpgrade(method, path, body, {
          ...auth,
          'X-ERP-Client-Version': config.previousVersion,
        });
      }
      const restored = await fetch(base + 'auth/check-status', {
        headers: { ...auth, ...version },
      });
      assert.equal(restored.status, 200);
      const state = await fetch(base + 'projects/' + n, {
        headers: { ...auth, ...version },
      });
      assert.equal(state.status, 200);
      const after = await state.json();
      assert.equal(after.status, unchanged.status);
      assert.equal(after.version, unchanged.version);
      assert.deepEqual(after.progress, unchanged.progress);
      assert.equal(after.invoices.length, 3);
      console.log(
        'PC',
        i + 1,
        '0.2.4 and unversioned requests denied, session and financial balances preserved.',
      );
    }
    await boot(null);
    await exerciseRecovery();
    async function exerciseRecovery() {
      const auth = { ...version, Authorization: 'Bearer ' + token };
      const file = (name) => {
        const data = new FormData();
        const bytes = Buffer.from(pdf([[name]]));
        data.append(
          'file',
          new Blob([bytes], { type: 'application/pdf' }),
          name + '.pdf',
        );
        return { data, bytes };
      };
      const record = await create(n + 10);
      const state = async () =>
        (await call('retired-documents')).data.filter(
          (e) => e.source_id === record.id,
        );
      const upload = 'files/projects/' + record.id + '?expected_version=';
      const original = file('Original');
      const first = await call(upload + 1, original.data);
      const second = await call(upload + 2, file('New').data);
      assert.equal(second.version, 3);
      assert.equal(
        (await fetch(origin + first.url, { headers: auth })).status,
        404,
      );
      assert.equal(
        (
          await fetch(base + upload + 2, {
            method: 'POST',
            headers: auth,
            body: file('Stale').data,
          })
        ).status,
        409,
      );
      const [entry] = await state();
      assert.equal((await state()).length, 1);
      assert.equal(entry.source_id, record.id);
      assert.equal(entry.retired_by, (await call('auth/check-status')).id);
      assert.ok(!entry.object_url && entry.has_current && entry.allowed);
      assert.equal(
        (
          await fetch(base + 'retired-documents', {
            headers: { ...version, Authorization: 'Bearer ' + other.token },
          })
        ).status,
        403,
      );
      const action = 'retired-documents/' + entry.id;
      const confirmed = { confirmed: true, revision: entry.revision };
      const copy = await fetch(base + action + '/copy', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(confirmed),
      });
      assert.ok(copy.ok);
      assert.deepEqual(Buffer.from(await copy.arrayBuffer()), original.bytes);
      assert.deepEqual(
        await call(action + '/restore', { ...confirmed, replace: true }),
        { restored: true },
      );
      assert.equal(
        (
          await fetch(base + action + '/restore', {
            method: 'POST',
            headers: { ...auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...confirmed, replace: true }),
          })
        ).status,
        409,
      );
      const live = await call('projects/' + record.id);
      assert.equal(live.pdf_path, first.url);
      assert.equal(live.version, 4);
      const restored = await fetch(origin + first.url, { headers: auth });
      assert.deepEqual(
        Buffer.from(await restored.arrayBuffer()),
        original.bytes,
      );
      assert.equal(
        (await fetch(origin + second.url, { headers: auth })).status,
        404,
      );
      await call(
        'projects/' + record.id + '?expected_version=4',
        undefined,
        'DELETE',
      );
      const deleted = await state();
      assert.equal(deleted.length, 2);
      assert.ok(deleted.every((e) => !e.allowed));
      assert.equal(
        (await fetch(origin + first.url, { headers: auth })).status,
        404,
      );
      console.log(
        '0.2.4 -> 0.2.5 replacement, unlink, audit, stale write, private copy and byte-exact recovery OK',
      );
    }
    console.log(
      '0.2.4 login reaches the simulated updater. No installation executed.',
    );
  } finally {
    await browser?.close();
    await app?.close();
    process.chdir(prior);
  }
}).catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
