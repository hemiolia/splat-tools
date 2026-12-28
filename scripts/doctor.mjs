import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inspect } from './inspect.mjs';

const usage = 'npm run doctor -- [--archive 本体の場所] [--source nxapiのソースの場所] [--json]';

function report(label, pkg) {
  if (!pkg) {
    console.log(label + ' は見つからないため比較対象外です。');
    return;
  }
  console.log(label + '  nxapi ' + (pkg.installed ?? '不明') + '  固定版 ' + (pkg.locked ?? '不明') +
    (pkg.revision ? '  リビジョン ' + pkg.revision : ''));
  for (const issue of pkg.issues) console.log('  ' + issue);
  for (const [name, missing] of [
    ['対戦・バイトの dump-results', pkg.dumpMissing],
    ['本体のログイン・収集', pkg.runtimeMissing],
  ]) {
    console.log('  ' + name + (missing.length ? 'に不足  ' + missing.join('、') : 'の定義あり'));
  }
}

function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        archive: { type: 'string' }, source: { type: 'string' },
        json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    }));
    if (values.archive === '' || values.source === '') throw new Error();
  } catch {
    console.error('引数を確認してください。\n' + usage);
    return 2;
  }
  if (values.help) {
    console.log(usage);
    return 0;
  }

  const result = inspect(fileURLToPath(new URL('../', import.meta.url)), values);
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    report('調査用', result.tools);
    report('SQuidLite3 本体', result.archive);
    const missing = result.sourceMissing;
    console.log(missing === null ? '参照ソースは任意です。今回は未検出です。'
      : missing.length ? '参照ソースに不足  ' + missing.join('、') : '参照ソースの3ファイルを確認しました。');
    if (result.tools.runtimeMissing.length) console.log('調査用の nxapi は本体に流用できません。');
    if (!result.ok) console.log('導入内容を確認してください。');
    console.log('静的な点検です。認証や通信の成否は判定しません。');
  }
  return result.ok ? 0 : 1;
}

process.exitCode = main();
