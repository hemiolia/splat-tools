import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { inspect } from '../scripts/inspect.mjs';

const pinned = '1.6.1-next.257';
const built = pinned + '+sha.47c9d35';
const revision = '47c9d35d9d51d33e62dd6d3733b616e0ad31b02b';
const stableRevision = '6da54cde098bba3da3b6a141fc044c4d165c8aea';
const secret = 'SYNTHETIC_PRIVATE_VALUE';

function put(root, file, value) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
}

function metadata(root, archive, {
  declared = archive ? pinned : '^1.6.1',
  locked = archive ? pinned : '1.6.1',
  installed = archive ? built : locked,
  git = archive ? revision : stableRevision,
} = {}) {
  const dependencies = { nxapi: declared };
  put(root, 'package.json', { name: archive ? 'squidlite3' : 'splat-tools', dependencies });
  put(root, 'package-lock.json', {
    packages: { '': { dependencies }, 'node_modules/nxapi': { version: locked } },
  });
  put(root, 'node_modules/nxapi/package.json', {
    name: 'nxapi', version: installed, exports: { '.': './dist/exports/index.js' },
    __nxapi_git: git === null ? undefined : { revision: git },
    __nxapi_auth: { cli: { client_id: secret } },
  });
}

function setup(root, archive = false) {
  metadata(root, archive);
  const dist = join(root, 'node_modules/nxapi/dist');
  put(dist, 'exports/index.js', 'throw Error("Never execute package code")');
  put(dist, 'cli/splatnet3/dump-results.js', 'export function dumpResults() {}\nexport async function dumpCoopResults() {}');
  put(dist, 'util/useragent.js', 'export function addUserAgent() {}');
  put(dist, 'util/storage.js', "export { paths } from './product.js';\nexport async function initStorage() {}");
  put(dist, 'util/product.js', 'export const paths = {}');
  put(dist, 'common/auth/splatnet3.js', 'export async function getBulletToken() {}');
  put(dist, 'common/auth/coral.js', 'export async function getToken() {}');
  put(dist, 'api/coral.js', archive ? 'export class NintendoAccountSessionAuthorisationCoral {}' : 'export class CoralApi {}');
  if (archive) {
    put(dist, 'util/nxapi-auth.js', 'export class NxapiClientAssertionProvider {}\nexport function setClientAssertionProvider() {}');
  }
  return dist;
}

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'splat-tools-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'splat-tools');
  const archive = join(base, 'ikaring-archive');
  const dist = setup(root);
  return { base, root, archive, dist };
}

test('調査用だけでも点検できる。本体に不足する定義と参照ソースの有無を表示する', t => {
  const { root } = fixture(t);
  const result = inspect(root);
  assert.equal(result.ok, true);
  assert.equal(result.archive, null);
  assert.equal(result.sourceMissing, null);
  assert.deepEqual(result.tools.runtimeMissing, [
    'util/nxapi-auth.js', 'api/coral.js#NintendoAccountSessionAuthorisationCoral',
  ]);
});

test('隣接する本体のビルド情報付き版と paths の再エクスポートを認識する', t => {
  const { root, archive } = fixture(t);
  setup(archive, true);
  const result = inspect(root);
  assert.equal(result.ok, true);
  assert.equal(result.archive.installed, built);
  assert.equal(result.archive.revision, '47c9d35');
  assert.equal(result.tools.revision, '6da54cd');
  assert.deepEqual(result.archive.runtimeMissing, []);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
});

test('調査用のままの版を本体で使った場合は不合格', t => {
  const { root, archive } = fixture(t);
  setup(archive);
  metadata(archive, true, { declared: '1.6.1', locked: '1.6.1', installed: '1.6.1', git: stableRevision });
  const result = inspect(root);
  assert.equal(result.ok, false);
  assert.equal(result.tools.ok, true);
  assert.deepEqual(result.archive.issues, []);
  assert.deepEqual(result.archive.runtimeMissing, result.tools.runtimeMissing);
});

test('バイトの定義が欠落した場合、対戦だけでは通らない', t => {
  const { root, dist } = fixture(t);
  put(dist, 'cli/splatnet3/dump-results.js', 'export function dumpResults() {}\n// export function dumpCoopResults() {}');
  const result = inspect(root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.tools.dumpMissing, ['cli/splatnet3/dump-results.js#dumpCoopResults']);
});

test('名前の接頭辞が同じ別の関数を認めない', t => {
  const { root, archive } = fixture(t);
  const dist = setup(archive, true);
  put(dist, 'common/auth/splatnet3.js', 'export function getBulletTokenExtra() {}');
  const result = inspect(root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.archive.runtimeMissing, ['common/auth/splatnet3.js#getBulletToken']);
});

test('インストール版と lock のずれは定義が揃っていても不合格', t => {
  const { root, archive } = fixture(t);
  setup(archive, true);
  metadata(archive, true, { installed: '1.6.1', git: stableRevision });
  const result = inspect(root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.archive.issues, ['導入版と固定版が一致しません']);
});

for (const [locked, allowed] of [
  ['1.6.0', false], ['1.6.1', true], ['1.6.10', true], ['1.10.0', true], ['2.0.0', false],
  [pinned, false], ['1.7.0-next.1', false], ['1.06.1', false],
]) {
  test('調査用の ^1.6.1 と固定版 ' + locked + ' の照合', t => {
    const { root } = fixture(t);
    metadata(root, false, locked === pinned ? { locked, installed: built, git: revision } : { locked });
    const result = inspect(root);
    assert.equal(result.ok, allowed);
    assert.equal(result.tools.issues.length === 0, allowed);
  });
}

for (const [name, values, allowed] of [
  ['固定版と導入版に同じ +sha', { locked: built }, true],
  ['固定版に完全なリビジョン', { locked: pinned + '+sha.' + revision }, true],
  ['宣言・固定版・導入版が同じ +sha', { declared: built, locked: built }, true],
  ['固定版の +sha が導入版と異なる', { locked: pinned + '+sha.6da54cd' }, false],
  ['固定版にだけ +sha', { locked: built, installed: pinned }, false],
  ['導入版の +sha がパッケージのリビジョンと異なる', { git: stableRevision }, false],
  ['導入版の長い +sha が8桁目から異なる', { installed: built + '0' }, false],
  ['リビジョン欠落', { git: null }, false],
  ['リビジョン形式不正', { git: secret }, false],
  ['本体が範囲指定', { declared: '^1.6.1' }, false],
]) {
  test('本体のビルド照合　' + name, t => {
    const { root, archive } = fixture(t);
    setup(archive, true);
    metadata(archive, true, values);
    const result = inspect(root);
    assert.equal(result.ok, allowed);
    assert.equal(result.archive.issues.length === 0, allowed);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
  });
}

for (const [label, source] of [
  ['複数行コメント', '/*\nexport function getToken() {}\n*/'],
  ['テンプレート文字列', '\x60\nexport function getToken() {}\n\x60'],
  ['ドル記号付きの別名', 'export function getToken$() {}'],
]) {
  test(label + 'を有効な定義と誤認しない', t => {
    const { root, archive } = fixture(t);
    const dist = setup(archive, true);
    put(dist, 'common/auth/coral.js', source);
    assert.deepEqual(inspect(root).archive.runtimeMissing, ['common/auth/coral.js#getToken']);
  });
}

test('文字列の中のコメント開始記号で後続の定義が隠れない', t => {
  const { root, archive } = fixture(t);
  const dist = setup(archive, true);
  put(dist, 'common/auth/coral.js', 'const token = "/*";\n  export async function getToken() {}');
  assert.equal(inspect(root).ok, true);
});

test('paths の再エクスポートには参照先の定義も必要', t => {
  const { root, archive } = fixture(t);
  const dist = setup(archive, true);
  put(dist, 'util/product.js', '/*\nexport const paths = {};\n*/');
  const result = inspect(root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.archive.runtimeMissing, ['util/storage.js#paths']);
});

test('指定した任意ソースの不足を特定し、3ファイルが揃うと通る', t => {
  const { root, base } = fixture(t);
  const source = join(base, '資料');
  put(source, 'src/cli/splatnet3/dump-results.ts', '// fixture');
  put(source, 'src/api/splatnet3.ts', '// fixture');
  const first = inspect(root, { source });
  assert.equal(first.ok, false);
  assert.deepEqual(first.sourceMissing, ['src/common/auth/splatnet3.ts']);
  put(source, 'src/common/auth/splatnet3.ts', '// fixture');
  assert.equal(inspect(root, { source }).ok, true);
});

test('壊れた JSON と依存の欠落はエラーにし、内容とパスを出さない', t => {
  const { root, base } = fixture(t);
  put(root, 'package-lock.json', secret);
  put(root, 'node_modules/nxapi/package.json', { name: 'nxapi', version: secret });
  const result = inspect(root, { archive: join(base, secret) });
  assert.equal(result.ok, false);
  assert.equal(result.tools.installed, null);
  assert.equal(result.archive.installed, null);
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.ok(!JSON.stringify(result).includes(base));
});

test('CLI は別の作業場所から空白入りの相対パス、JSON、終了値を扱う', t => {
  const { root, base } = fixture(t);
  const name = 'SQuidLite3 本体';
  setup(join(base, name), true);
  mkdirSync(join(root, 'scripts'));
  for (const file of ['doctor.mjs', 'inspect.mjs']) {
    copyFileSync(new URL('../scripts/' + file, import.meta.url), join(root, 'scripts', file));
  }
  const cli = (...args) => spawnSync(process.execPath, [join(root, 'scripts/doctor.mjs'), ...args], {
    cwd: base, encoding: 'utf8',
  });
  const json = cli('--archive', name, '--json');
  assert.equal(json.status, 0);
  assert.equal(JSON.parse(json.stdout).archive.installed, built);
  assert.equal(cli('--archive', secret).status, 1);
  assert.equal(cli('--source', secret).status, 1);
  assert.equal(cli('--archive').status, 2);
  assert.equal(cli('--archive', '').status, 2);
  assert.equal(cli('--unknown').status, 2);
  assert.equal(cli('--help').status, 0);
  const human = cli('--archive', name);
  assert.equal(human.status, 0);
  assert.match(human.stdout, /対戦・バイト/);
  assert.match(human.stdout, /util\/nxapi-auth.js/);
  assert.ok(!(human.stdout + human.stderr).includes(secret));
});
