import express from 'express';
import request from 'supertest';
import { clientVersionGate, meetsMinimum } from './client-version';

describe('Minimum client policy', () => {
  it('uses numeric parts and rejects malformed values', () => {
    expect(meetsMinimum('0.10.0', '0.9.2')).toBe(true);
    expect(meetsMinimum('0.2.2', '0.2.3')).toBe(false);
    expect(meetsMinimum('1.0.0', '1.0.0')).toBe(true);
    expect(() => clientVersionGate('0.3')).toThrow();
  });
  it('protects business traffic without blocking GET health, preflight or updater', async () => {
    const app = express();
    app.use('/api/v1', clientVersionGate('0.2.3'));
    app.use((_req, res) => res.sendStatus(204));
    const api = request(app);
    for (const header of [undefined, '0.2.2', '0.2.3beta', '']) {
      const call = api.patch('/api/v1/projects/id');
      if (header !== undefined) call.set('X-ERP-Client-Version', header);
      const { body } = await call.expect(426);
      expect(body).toMatchObject({
        code: 'CLIENT_UPDATE_REQUIRED',
        minimum: '0.2.3',
      });
    }
    await api.get('/api/v1/reports/changes').expect(426);
    await api
      .get('/api/v1/reports/changes')
      .set('X-ERP-Client-Version', '0.2.3')
      .expect(204);
    await api.options('/api/v1/projects').expect(204);
    await api.get('/api/v1').expect(204);
    await api.get('/updates/latest.json').expect(204);
  });
});
