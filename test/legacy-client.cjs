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
    async function call(path, data, method = data ? 'POST' : 'GET') {
      const form = data instanceof FormData;
      const r = await fetch(base + path, {
        method,
        headers: {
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
    const create = (sheet, net = 780000) =>
      call('projects', {
        sheet,
        client_id: client.id,
        title: 'Obra ' + sheet,
        date: '2026-12-01',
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
    assert.equal(shown.match(/SII N/g)?.length, 1);
    assert.match(shown, /Facturado[^\n]+\n\$(600|200)\.000/);
    console.log(
      '0.2.2 plan displays a single invoice:',
      shown.split('\n').slice(5, 9).join(' '),
    );
    await page
      .getByRole('button', {
        name: /Facturación y cuotas|Facturas/,
        exact: true,
      })
      .last()
      .click();
    await page.getByText('Editar factura', { exact: true }).first().waitFor();

    assert.equal(
      await page.getByText('Editar factura', { exact: true }).count(),
      3,
    );
    await page.getByText('Editar factura', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await page
      .getByText(/Esta cuota ya tiene una factura activa/)
      .first()
      .waitFor();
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
      '0.2.2 list has 3 invoices. Editor refused. Unpaid closure and unapproved excess blocked.',
    );
    const other = await call('auth/register', {
      email: 'second@example.org',
      password: 'Synthetic023',
      full_name: 'Second Operator',
    });
    await page.context().close();
    assert.equal(browser.contexts().length, 0);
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
                  currentVersion: '0.2.2',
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
      if (saved) await pc.getByText('No se pudo validar la sesión').waitFor();
      else await pc.locator('form').waitFor();
      await pc
        .getByRole('button', { name: 'Actualizar a ' + config.targetVersion })
        .click();
      await pc
        .getByText(saved ? /No se pudo verificar/ : /Guarda y cierra/)
        .waitFor();
      assert.equal(await pc.evaluate(() => window.attempts), saved ? 1 : 0);
      await pc.context().close();
    }
    const version = { 'X-ERP-Client-Version': config.targetVersion };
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
        const result = await fetch(base + path, {
          method,
          headers: auth,
          body: JSON.stringify(body),
        });
        assert.equal(result.status, 426, path);
        assert.equal((await result.json()).minimum, config.targetVersion);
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
        'old session denied before business logic, update requested, compatible session restored.',
      );
    }
    await boot(null);
    console.log(
      '0.2.2 login detects update but blocks installation. Manual download required.',
    );
  } finally {
    await browser?.close();
    await app?.close();
    process.chdir(prior);
  }
}).catch((e) => {
  console.error(e.name, e.message);
  process.exitCode = 1;
});
