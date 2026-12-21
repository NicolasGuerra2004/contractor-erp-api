const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { B2DocumentStorage } = require('../dist/files/b2-storage');
const {
  privateRoot,
  inventory,
  capture,
  restore,
  verify,
  compare,
} = require('../scripts/document-archive.cjs');

const root = privateRoot(true);
const folder = () => fs.mkdtempSync(path.join(root, 'test-'));
const db = {
  query: async () => [
    { folder: 'projects', url: '/api/v1/files/projects/base.pdf' },
  ],
};

function fixture() {
  const state = { downloads: 0, version: 'v2', error: 0 };
  const Key = 'projects/base.pdf';
  const object = (version) => ({
    Key,
    Size: 2,
    LastModified: new Date(1000),
    ETag: version,
    VersionId: version,
    IsLatest: version === state.version,
  });
  const storage = new B2DocumentStorage(
    {
      async send(command) {
        const { Prefix, KeyMarker, VersionIdMarker, VersionId, IfMatch } =
          command.input;
        switch (command.constructor.name) {
          case 'ListObjectsV2Command':
            return {
              Contents:
                Prefix === 'projects/' && state.version
                  ? [object(state.version)]
                  : [],
            };
          case 'ListObjectVersionsCommand':
            if (state.error)
              throw Object.assign(Error('simulated'), {
                $metadata: { httpStatusCode: state.error },
              });
            if (Prefix !== 'projects/') return {};
            if (KeyMarker) {
              assert.equal(VersionIdMarker, 'v2');
              return { Versions: [object('v1')] };
            }
            return {
              Versions: state.version ? [object(state.version)] : [],
              IsTruncated: true,
              NextKeyMarker: Key,
              NextVersionIdMarker: 'v2',
              DeleteMarkers: [
                {
                  Key: 'projects/deleted.pdf',
                  LastModified: new Date(2000),
                  VersionId: 'gone',
                  IsLatest: true,
                },
              ],
            };
          case 'GetObjectCommand': {
            state.downloads++;
            const content = VersionId ?? state.version;
            assert.equal(IfMatch, content);
            if (state.changing) state.version = 'v4';
            return {
              VersionId,
              ETag: content,
              Body: Readable.from([Buffer.from(content)]),
            };
          }
          default:
            throw Error('unexpected remote command');
        }
      },
    },
    'synthetic',
  );
  return { state, storage };
}

void test('paginated B2 versions, deletion markers, incremental copy and independent restores', async () => {
  const dir = folder();
  const { state, storage } = fixture();
  const first = await capture(dir, db, storage);
  assert.equal(first.count, 3);
  assert.equal(first.downloaded, 2);
  assert.equal((await capture(dir, db, storage)).downloaded, 0);
  assert.equal(state.downloads, 2);
  state.version = 'v3';
  await assert.rejects(compare(dir, first.id, db, storage));
  assert.equal((await capture(dir, db, storage)).downloaded, 1);
  state.version = null;
  assert.deepEqual((await inventory(db, storage)).missing, [
    'projects/base.pdf',
  ]);
  await assert.rejects(capture(dir, db, storage), /Missing referenced/);
  await capture(dir, { query: async () => [] }, storage);
  const target = await restore(dir, first.id);
  const current = path.join(target, 'current/projects/base.pdf');
  assert.equal(fs.readFileSync(current, 'utf8'), 'v2');
  const history = fs.readdirSync(path.join(target, 'history'))[0];
  assert.equal(
    fs.readFileSync(
      path.join(target, 'history', history, 'projects/base.pdf'),
      'utf8',
    ),
    'v1',
  );
  fs.writeFileSync(current, 'xx');
  assert.notEqual(await restore(dir, first.id), target);
});

void test('unsupported version API, denied permissions, source drift and corruption', async () => {
  const dir = folder();
  const { state, storage } = fixture();
  state.error = 403;
  await assert.rejects(capture(dir, db, storage), /simulated/);
  state.error = 501;
  state.changing = true;
  await assert.rejects(capture(dir, db, storage), /Source changed/);
  state.changing = false;
  const { id, versioned } = await capture(dir, db, storage);
  assert.equal(versioned, false);
  const data = await verify(dir, id);
  fs.writeFileSync(path.join(dir, data.entries[0].sha256 + '.blob'), 'xx');
  await assert.rejects(restore(dir, id), /SHA-256/);
  await assert.rejects(capture(dir, db, storage), /SHA-256/);
  fs.appendFileSync(path.join(dir, id + '.json'), ' ');
  await assert.rejects(verify(dir, id), /inventory SHA-256/);
  await assert.rejects(restore(dir, '../escape'));
  await assert.rejects(
    inventory(
      {
        query: async () => [
          { folder: 'projects', url: '/api/v1/files/projects/../file' },
        ],
      },
      storage,
    ),
  );
});
