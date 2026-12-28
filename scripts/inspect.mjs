import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// The archive calls these names in nxapi-runtime.mjs, login.mjs and bridge.mjs.
// Read the published JS as text. Importing nxapi could initialise its own runtime.
const dump = {
  'cli/splatnet3/dump-results.js': ['dumpResults', 'dumpCoopResults'],
};
const runtime = {
  'util/useragent.js': ['addUserAgent'],
  'util/nxapi-auth.js': ['NxapiClientAssertionProvider', 'setClientAssertionProvider'],
  'util/storage.js': ['initStorage', 'paths'],
  'api/coral.js': ['NintendoAccountSessionAuthorisationCoral'],
  'common/auth/coral.js': ['getToken'],
  'common/auth/splatnet3.js': ['getBulletToken'],
};
const references = [
  'src/api/splatnet3.ts',
  'src/cli/splatnet3/dump-results.ts',
  'src/common/auth/splatnet3.ts',
];

function read(file) {
  try {
    if (statSync(file).isFile()) return readFileSync(file, 'utf8');
  } catch {
    // Never print file contents, local paths, or a raw exception.
  }
  return '';
}

function manifest(file) {
  try {
    return JSON.parse(read(file));
  } catch {
    return null;
  }
}

// Mask comments and string contents in one pass. Keep the one module specifier
// used by the storage re-export. This checks nxapi's emitted JS, not arbitrary JS.
function moduleCode(file) {
  const literals = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60/g;
  return read(file).replace(literals, token => {
    if (token.startsWith('/')) return ' ';
    return /^(['"])\.\/product\.js\1$/.test(token) ? token : '""';
  });
}

function exportsName(dir, source, name) {
  const declaration = new RegExp('^[ \\t]*export\\s+(?:async\\s+)?(?:function|class|const)\\s+' +
    name + '(?=\\s*(?:[({=]|extends\\s))', 'm');
  if (declaration.test(source)) return true;
  return name === 'paths' &&
    /^[ \t]*export\s*\{\s*paths\s*\}\s*from\s*(['"])\.\/product\.js\1/m.test(source) &&
    /^[ \t]*export\s+const\s+paths\s*=/m.test(moduleCode(join(dir, 'dist/util/product.js')));
}

function missingExports(dir, required) {
  const missing = [];
  for (const [file, names] of Object.entries(required)) {
    const source = moduleCode(join(dir, 'dist', file));
    if (!source) {
      missing.push(file);
      continue;
    }
    for (const name of names) {
      if (!exportsName(dir, source, name)) missing.push(file + '#' + name);
    }
  }
  return missing;
}

function version(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-next\.(\d+))?(?:\+sha\.([a-f0-9]{7,40}))?$/.exec(value);
  if (!match) return null;
  const parts = match.slice(1, 5).filter(part => part !== undefined);
  if (parts.some(part => !Number.isSafeInteger(Number(part)) || String(Number(part)) !== part)) return null;
  return { value, base: value.split('+')[0], sha: match[5], numbers: parts.map(Number) };
}

// The archive pins its dependency. Only the tools also accept a stable ^x.y.z range.
function allows(declared, locked, archive) {
  if (!locked || typeof declared !== 'string') return false;
  if (archive || !declared.startsWith('^')) return declared === locked.value || declared === locked.base;
  const floor = version(declared.slice(1));
  if (!floor || floor.sha || floor.numbers.length !== 3 || locked.numbers.length !== 3) return false;
  const [major, minor, patch] = locked.numbers;
  const [first, second, third] = floor.numbers;
  if (major !== first) return false;
  if (minor !== second) return major > 0 && minor > second;
  return major === 0 && minor === 0 ? patch === third : patch >= third;
}

function inspectPackage(root, archive) {
  const dir = join(root, 'node_modules', 'nxapi');
  const project = manifest(join(root, 'package.json'));
  const lock = manifest(join(root, 'package-lock.json'))?.packages;
  const pkg = manifest(join(dir, 'package.json'));
  const declared = project?.dependencies?.nxapi;
  const locked = version(lock?.['node_modules/nxapi']?.version);
  const installed = version(pkg?.version);
  const git = pkg?.__nxapi_git?.revision;
  const revision = typeof git === 'string' && /^[a-f0-9]{40}$/.test(git) ? git : null;
  const issues = [];
  if (archive && !['squidlite3', 'ikaring-archive'].includes(project?.name)) {
    issues.push('本体の package.json が見つからないか、プロジェクト名が違います');
  }
  if (lock?.['']?.dependencies?.nxapi !== declared || !allows(declared, locked, archive)) {
    issues.push('nxapi の指定と package-lock.json を確認してください');
  }
  if (pkg?.name !== 'nxapi' || !installed) {
    issues.push('nxapi のパッケージ名と版を確認してください');
  } else if (locked && installed.base !== locked.base) {
    issues.push('導入版と固定版が一致しません');
  } else if ((locked?.sha && !installed.sha) ||
      [locked?.sha, installed.sha].some(sha => sha && !revision?.startsWith(sha))) {
    issues.push('nxapi の固定版・導入版の +sha とパッケージのリビジョンを確認してください');
  }
  if (pkg?.exports?.['.'] !== './dist/exports/index.js' || !read(join(dir, 'dist/exports/index.js'))) {
    issues.push('nxapi の入口が想定と異なるか、ファイルが見つかりません');
  }
  const dumpMissing = missingExports(dir, dump);
  const runtimeMissing = missingExports(dir, runtime);
  return {
    ok: !issues.length && !(archive ? runtimeMissing : dumpMissing).length,
    installed: installed?.value ?? null, locked: locked?.value ?? null,
    revision: revision?.slice(0, 7) ?? null,
    dumpMissing, runtimeMissing, issues,
  };
}

function present(dir) {
  try {
    return !!statSync(dir, { throwIfNoEntry: false });
  } catch {
    // A permission error must lead to a failed check, not a skipped directory.
    return true;
  }
}

export function inspect(root, { archive, source } = {}) {
  const archiveDir = archive ?? join(root, '..', 'ikaring-archive');
  const sourceDir = source ?? join(root, 'nxapi-src');
  const tools = inspectPackage(root, false);
  const app = archive || present(archiveDir) ? inspectPackage(archiveDir, true) : null;
  const missing = source || present(sourceDir) ? references.filter(file => !read(join(sourceDir, file))) : null;
  return {
    ok: tools.ok && (app?.ok ?? true) && !missing?.length,
    tools,
    archive: app,
    sourceMissing: missing,
  };
}
