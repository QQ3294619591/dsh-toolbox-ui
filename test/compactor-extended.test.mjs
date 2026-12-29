import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeLines } from '../test-support/line-runs-decoder.mjs'
import { decodeNavigationDisplay } from '../test-support/release-evaluation/navigation-decoder.mjs'
import { matchCommandTemplate } from '../lib/compactor/matcher.js'
import { getFilterAdmission, SUPPORTED_FILTERS } from '../lib/compactor/registry.js'
import { createWasmCompactor } from '../lib/compactor/wasm-host.js'

const match = (command, tool = 'bash') => matchCommandTemplate(tool, command, SUPPORTED_FILTERS)
const wasm = createWasmCompactor()
const transform = (filter, stdout, extra = {}) => wasm.transform({
  filter, stdout, stderr: '', tool: 'bash', exitCode: 0, ...extra,
})
const rows = (n, render) => Array.from({ length: n }, (_, i) => render(i))

test('new templates use fixed audit labels and explicit output families', () => {
  for (const [command, templateId, filter] of [
    ['find . -type f -name "*.ts" -print', 'find:files', 'file-list-v1'],
    ['fd --type f main src', 'fd:files', 'file-list-v1'],
    ['ls -1 src/**/*.ts', 'ls:files', 'file-list-v1'],
    ['git ls-tree -r --name-status HEAD', 'git:ls-tree-names', 'file-list-v1'],
    ['git show HEAD~1', 'git:show', 'git-show-v1'],
    ['git -C app stash list', 'git:stash-list', 'cli-report-v1'],
    ['kubectl -n prod logs api --tail=200', 'kubectl:logs', 'line-runs-v1'],
    ['docker compose -f local.yml logs api', 'docker:compose-logs', 'line-runs-v1'],
    ['tail -n 120 /tmp/build.log', 'tail:log', 'line-runs-v1'],
    ['wc -l src/*.ts', 'wc:counts', 'cli-report-v1'],
    ['bundle exec rspec spec', 'rspec:test', 'test-progress-v1'],
    ['bundle exec rake test', 'rake:test', 'test-progress-v1'],
    ['vendor/bin/phpunit', 'phpunit:test', 'test-progress-v1'],
    ['ctest --output-on-failure', 'ctest:test', 'test-progress-v1'],
    ['dotnet restore', 'dotnet:restore', 'cli-report-v1'],
    ['npx ng build', 'ng:build', 'cli-report-v1'],
    ['pnpm exec prisma migrate status', 'prisma:migrate', 'cli-report-v1'],
    ['nix search nixpkgs node', 'nix:search', 'cli-report-v1'],
    ['psql -c "select id from demo"', 'psql:table', 'line-runs-v1'],
    ['aws s3api list-buckets', 'aws:json', 'json-toon-v1'],
    ['curl -fsSL https://example.test/users', 'curl:json', 'json-toon-v1'],
  ]) {
    const actual = match(command)
    assert.equal(actual.templateId, templateId, command)
    assert.equal(actual.filter, filter, command)
    assert.equal(actual.matched, true, command)
    assert.equal(matchCommandTemplate('bash', command, []).matched, false, command)
  }
})

test('unknown flags, formats, readers, shell expressions and indirect forms fail closed', () => {
  for (const command of [
    'find . -exec cat {} \\;', 'find . -delete', 'find . -exec echo {} +',
    'find . -print0', 'find . -printf "%s"', 'find . -ls', 'find . | sort',
    'find . -type f 2>&1', 'fd -x cat', 'fd --exec-batch cat', 'fd -0', 'ls -l --json',
    'git show HEAD:package.json', 'git show --format=json', 'git show -p',
    'git show --stat', 'git show -U8', 'git show HEAD..main', 'git show HEAD -- src/index.ts',
    'git -c color.ui=always show', 'GIT_DIR=.git git show HEAD', 'git stash list --format=%s',
    'git stash show', 'git ls-tree -z --name-status HEAD', 'git ls-tree HEAD',
    'cat src/main.ts', 'cat data.json', 'cat *.log', 'cat -n server.log', 'cat "$file.log"',
    'head -c 42 app.log', 'tail -f app.log', 'tail app.log file.log', 'tail -n +20 app.log',
    'cat app.log | head', 'cd tmp && cat app.log', 'head -n 5 data.txt',
    'diff src/a.js src/b.js', 'wc --files0-from=-', 'wc -c', 'env find .',
    'kubectl logs -f app', 'docker logs --follow web', 'kubectl exec pod -- cat app.log',
    'psql -A -t', 'psql --csv', 'nix search --json nixpkgs node', 'nix search -vv nixpkgs',
    'curl -i https://example.test', 'curl -o out https://example.test', 'curl file:///tmp/x',
    'curl -s https://example.test | jq .', 'aws s3 cp file s3://bucket', 'aws sts get-caller-identity --output text',
    'rspec --format json', 'ctest --show-only=json-v1', 'phpunit --list-tests', 'gt log --json',
    'ng build --watch', 'prisma migrate diff', 'npx prisma migrate diff --script', 'unknown data.log',
  ]) assert.equal(match(command).matched, false, command)
  for (const command of ['ls -1 src', 'find . -type f', 'cat demo.log', 'tail -n 4 app.log', 'wc -l src/*.ts']) {
    assert.equal(match(command, 'pwsh').matched, false, command)
  }
  assert.equal(match('cat server.log', 'read').matched, false)
})

test('directory listings require exact host evidence and keep stderr and nonzero exits raw', () => {
  for (const templateId of ['find:files', 'ls:files', 'git:ls-tree-names']) {
    const context = { templateId, tool: 'bash', platform: 'linux', hostVersion: '0.4.0-rc.1' }
    const admitted = override => getFilterAdmission('file-list-v1', { ...context, ...override }).activeAllowed
    assert.equal(admitted({}), true)
    for (const override of [{ hostVersion: null }, { hostVersion: '0.3.0-rc.4' }, { platform: 'win32' }, { tool: 'pwsh' }]) {
      assert.equal(admitted(override), false)
    }
  }
  const paths = rows(50, i => 'src/lib/数据/models/model-' + i + '.ts').join('\n')
  for (const extra of [{ exitCode: 1 }, { stderr: 'error' }, { exitCode: null }]) {
    assert.equal(transform('file-list-v1', paths, extra).decision, 'keep')
  }
})

test('line blocks reverse exactly across CRLF, Unicode, quoted text, late errors and missing newlines', () => {
  for (const eol of ['\n', '\r\n']) {
    for (const tail of ['', eol]) {
      const stdout = [
        '开始', ...rows(16, () => 'polling: ready? false'),
        ...rows(80, i => `api | 服务 "account" /v1/checkout/operation-${i}`),
        'HTTP 429 retry in 710 ms',
        ...rows(55, i => `00:01:${String(i).padStart(2, '0')} INFO: 收到了 worker 的确认`),
        'ERROR: final attempt failed 503',
      ].join(eol) + tail
      const res = transform('line-runs-v1', stdout)
      assert.equal(res.facts.lossless, true)
      assert.deepEqual(res.losses ?? [], [])
      assert.equal(decodeLines(res.streams.stdout), stdout)
      assert.match(res.streams.stdout, /ERROR: final attempt failed 503/)
      for (const prefix of ['@repeat 3', '@suffix 3 "x"', '@prefix 5 "x"', '@wrap 5 ["",""]', '[lines: ', '\u001b[0m', '\0', 'x\ry']) {
        assert.equal(transform('line-runs-v1', prefix + '\n' + stdout).decision, 'keep', prefix)
      }
      for (const extra of [{ stderr: 'warning' }, { exitCode: null }, { exitCode: 1 }]) {
        assert.equal(transform('line-runs-v1', stdout, extra).decision, 'keep')
      }
    }
  }
})

test('paired line edges preserve empty, marker-like, quoted and Unicode fragments byte-for-byte', () => {
  const prefix = 'worker/请求/\u2028"customer": '
  const suffix = ' | received acknowledgement from the health check'
  for (const eol of ['\n', '\r\n']) {
    const bodies = ['17', '3', '', '@repeat 5', '📁\t', '"', 'אב', '🪿', '@wrap 2', ...rows(36, i => String(i))]
    const source = bodies.map(id => prefix + id + suffix).join(eol)
    for (const tail of ['', eol, eol + prefix + suffix, eol + prefix + suffix + eol]) {
      const res = transform('line-runs-v1', source + tail)
      assert.equal(res.decision, 'replace')
      if (!tail || tail === eol) assert.match(res.streams.stdout, /@wrap \d+ /)
      assert.equal(decodeLines(res.streams.stdout), source + tail)
    }
  }
})

test('psql output is reversible without a sidecar, including whitespace inside a value', () => {
  const text = ' name | value\n------+-----\n' + rows(44, i =>
    '  100 | ' + ' '.repeat(55) + i + ' | 李 | two  spaces').join('\n') + '\n(44 rows)\n'
  const options = { variant: 'psql' }
  const r = transform('line-runs-v1', text, options)
  assert.equal(r.facts.lossless, true)
  const decode = value => value.slice(value.indexOf('\n') + 1).replace(/~(\d+)~/g, (_, n) => ' '.repeat(Number(n)))
  assert.equal(decode(r.streams.stdout), text)
  const modest = ' id | descr       | code\r\n----+-------------+-------\r\n' +
    rows(80, i => ` ${i} | ABC         |    42`).join('\r\n') + '\r\n(80 rows)'
  const compact = transform('line-runs-v1', modest, options)
  assert.equal(compact.decision, 'replace')
  assert.equal(decode(compact.streams.stdout), modest)
  for (const invalid of ['~9~', '~', '\x01', '[table: ', 'a\rb']) {
    assert.equal(transform('line-runs-v1', invalid + text, options).decision, 'keep', invalid)
  }
  assert.equal(transform('line-runs-v1', text.replace('(44 rows)', ''), options).decision, 'keep')
  assert.deepEqual(match('psql -c "select 1"').filters, ['line-runs-v1'])
})

test('git show retains the whole commit, counts +++ and --- inside hunks and verifies hunk recall', async () => {
  const { selectFromSidecar } = await import('../lib/compactor/sidecar.js')
  const { planCompaction } = await import('../lib/compactor/plan-compaction.js')
  const { DEFAULT_COMPACTOR_CONFIG } = await import('../lib/compactor/config.js')
  const metadata = 'commit ' + 'a'.repeat(40) + '\nAuthor: Dev <dev@example.test>\nDate:   Thu Dec 10 12:34:56 2026 +0000\n\n    title\n\n    why this matters\n\n'
  const patch = 'diff --git a/foo b/foo\n--- a/foo\n+++ b/foo\n@@ -1,61 +1,61 @@\n--- old\n+++ new\n'
    + rows(60, i => '-old text ' + i + ' from fixture\n+new text ' + i + ' from fixture\n').join('')
  const stdout = metadata + patch
  const plan = recallAvailable => planCompaction({
    wasm, match: match('git show'), original: stdout, source: { tool: 'bash', exitCode: 0, stdout, stderr: '' },
    render: (out, _err, hint) => [out, hint].filter(Boolean).join('\n'), config: { ...DEFAULT_COMPACTOR_CONFIG, mode: 'active' },
    context: { sessionId: 'local', callId: 'show-1', tool: 'bash' }, recallAvailable,
    sidecarCapacity: { known: true, availableBytes: 90000 },
  })
  assert.equal(plan(false).reason, 'recall-unavailable')
  const result = plan(true)
  assert.ok(result.text.startsWith(metadata))
  assert.equal(result.facts.added, 61)
  assert.equal(result.facts.removed, 61)
  const record = JSON.parse(result.prepared.payload)
  for (const selector of ['file:foo', 'file:#1', 'hunk:#1:1']) {
    const selected = selectFromSidecar(record, selector)
    assert.equal(selected.ok, true)
    assert.match(selected.text, /new text 30/)
  }
  for (const invalid of [
    patch, metadata + 'contents\n' + patch, stdout + '\n' + stdout, stdout.replace('Author:', 'Merge:'),
    stdout.replace('@@ -1,61', '@@ -1,62'), stdout.replace('@@ -1,61', '@@ -1,60'),
    stdout.replace('--- a/foo', 'note not belonging to the patch\n--- a/foo'),
    stdout + 'trailing output\n', stdout.replace('+++ b/foo\n', ''),
  ]) {
    assert.equal(transform('git-show-v1', invalid).decision, 'keep')
  }
})

test('insight groups expose fixed names and preserve unknowns, separated by mode', async () => {
  const { addInsight, createInsights } = await import('../lib/compactor/insights.js')
  const data = createInsights()
  const event = { decision: 'bypass', mode: 'active', reason: 'sidecar-save-failed: PRIVATE_PATH' }
  addInsight(data, event, { raw: 250, saved: 0 })
  addInsight(data, { ...event, mode: 'shadow' }, null)
  addInsight(data, { ...event, decision: 'replace', templateId: 'git:SECRET_ARG' }, { raw: 14, saved: 7 })
  assert.deepEqual(data.active.kept, { recovery: { count: 1, bytes: 250 } })
  assert.deepEqual(data.shadow.kept, { recovery: { count: 1, bytes: null } })
  assert.deepEqual(data.active.commands, { git: { count: 1, bytes: 7 } })
  assert.doesNotMatch(JSON.stringify(data), /SECRET|PRIVATE/)
})

test('direct extensions protect machine output, streams, dry runs and unrecognized options in both shells', () => {
  for (const tool of ['bash', 'pwsh']) {
    for (const command of [
      'ng build --stats-json', 'pnpm exec ng build -w', 'npx ng build --mystery',
      'npm ls --parseable', 'pnpm list --parseable=true', 'yarn list --json',
      'prisma migrate dev --create-only', 'ng build --json=true', 'npm list -p',
      'docker logs -tf app', 'docker compose -f compose.yml logs -ft api',
      'docker --debug logs api', 'docker compose --ansi always logs api',
      'docker logs api --format json', 'docker logs --follow=false app', 'docker logs --tail --follow api',
      'docker logs app --no-such-option', 'kubectl logs -pf pod', 'kubectl logs --follow=true pod',
      'aws s3api list-buckets --format yaml', 'aws s3api list-buckets --query Buckets',
      'aws s3api list-buckets --output=json', 'aws codecommit list-pull-requests --generate-cli-skeleton',
      'composer install --dry-run', 'dotnet restore --verbosity quiet', 'dotnet restore -bl',
      'xcodebuild -list -json', 'xcodebuild -showBuildSettings', 'xcodebuild -version',
      'tofu plan -json=true', 'tofu plan -detailed-exitcode', 'tofu plan -out=plan',
      'rspec --out suite.xml', 'rspec -fd', 'ctest -T Test', 'ctest -VV', 'ctest --output-junit out.xml',
      'phpunit --coverage-text', 'vendor/bin/phpunit --testdox', 'vendor/bin/pest --compact',
      'vendor/bin/phpstan analyse --error-format=json', 'shellcheck -fjson test.sh',
      'prettier --check --debug-check app.ts', 'nx run-many --output-style=stream',
      'sqlfluff lint --format github-annotation', 'brew install --dry-run git',
    ]) assert.equal(match(command, tool).matched, false, tool + ': ' + command)
  }
  assert.equal(match('docker logs api', 'pwsh').filters.includes('terminal-clean-v1'), true)
  assert.equal(match('echo ok && docker logs -tf api', 'pwsh').matched, false)
  for (const [command, filter] of [
    ['ng build app --configuration production', 'cli-report-v1'],
    ['pnpm list --depth=2', 'line-runs-v1'], ['npm ls --all', 'line-runs-v1'],
    ['rspec spec --seed 50', 'test-progress-v1'], ['phpunit --filter LoginTest', 'test-progress-v1'],
    ['ctest --test-dir build --output-on-failure -j 4', 'test-progress-v1'],
    ['docker --context local compose -f compose.yml logs --tail 70 api', 'line-runs-v1'],
    ['aws codecommit list-pull-requests --repository-name demo --region us-west-1', 'json-toon-v1'],
    ['xcodebuild -scheme Demo -configuration Debug build', 'line-runs-v1'],
    ['tofu plan -no-color', 'terraform-v1'], ['tofu plan -input=false', 'terraform-v1'],
  ]) assert.equal(match(command).filter, filter, command)
})

test('wc knows its column count and Angular table cleanup leaves diagnostics intact', () => {
  for (const [command, count] of [
    ['wc *.txt', 3], ['wc -l *.txt', 1], ['wc -lw -mL *.txt', 4], ['wc -c -c *.txt', 1],
  ]) {
    const { variant } = match(command)
    const out = rows(40, i => ('       ' + (i+1)).repeat(count) + '   007  same  file ' + i + '.txt').join('\n')
    const result = transform('cli-report-v1', out, { variant })
    const filename = '  007  same  file 39.txt'
    assert.equal(result.streams.stdout.trimEnd().split('\n').at(-1), Array(count).fill('40').join(' ') + ' ' + filename)
    assert.equal(transform('cli-report-v1', out + '\npartial', { variant }).decision, 'keep')
  }
  const header = 'Initial chunk files         | Names        |  Raw size'
  const angular = rows(28, i => 'main.' + i + '.js           | vendor         |  20.1 kB').join('\n')
  const diagnostic = 'Warning: keep    words | in   a  message\n    src/path   with spaces:200'
  const options = {variant: match('ng build').variant}
  const compact = transform('cli-report-v1', [header, angular, diagnostic].join('\n'), options)
  assert.match(compact.streams.stdout, /main\.27\.js\|vendor\|20\.1 kB/)
  assert.ok(compact.streams.stdout.includes(diagnostic))
  assert.equal(transform('cli-report-v1', angular, options).decision, 'keep')
})

test('CTest only folds proven passes and their own consecutive Start lines', () => {
  const passed = rows(47, i => '      Start '+String(i+1).padStart(2)+': test_'+i+'\n'
    + String(i+1).padStart(2)+'/48 Test '+('#'+(i+1)).padStart(3)+': test_'+i+' ..........   Passed    0.00 sec')
  const failure = '      Start 48: late_failure\n48/48 Test #48: late_failure ....***Failed    0.02 sec\nx/y.cc:81: failure: Expected 5'
  const raw = passed.join('\n') + '\n' + failure
  const summary = '98% tests passed, 1 tests failed out of 48\n\nThe following tests FAILED:\n   48 - late_failure (Failed)'
  const options = { variant: 'ctest', stderr: 'Errors while running CTest', exitCode: 8 }
  const result = transform('test-progress-v1', raw + '\n' + summary, options)
  assert.ok(result.streams.stdout.endsWith(failure + '\n' + summary))
  assert.equal(result.streams.stderr, options.stderr)
  assert.equal(result.facts.condensedProgressLines, 94)
  assert.doesNotMatch(result.streams.stdout, /Start  1: test_0/)
  assert.equal(transform('test-progress-v1', raw, options).decision, 'keep')
  assert.equal(transform('test-progress-v1', raw + '\n' + summary.replace('out of 48', 'out of 46'), options).decision, 'keep')
})

test('mixed test progress preserves every failure marker and the complete failure report', () => {
  const diagnostic = '\nFailures:\n  1) data lost\n     Failure/Error: expected 2\n' + '.'.repeat(96) + '\n702 examples, 2 failures\n'
  const raw = '.'.repeat(380) + 'F' + '.'.repeat(200) + 'F' + '.'.repeat(120) + diagnostic
  const result = transform('test-progress-v1', raw, {variant:'rspec', exitCode:1})
  assert.ok(result.streams.stdout.endsWith(diagnostic))
  assert.match(result.streams.stdout.split('Failures:')[0], /F.*F/)
  assert.equal(transform('test-progress-v1', raw.replace('702 examples', '????'), {variant:'rspec', exitCode:1}).decision, 'keep')
})

test('default API JSON can compact non-tabular pages without changing number spellings, escapes, key order or tokens', async () => {
  const { planCompaction } = await import('../lib/compactor/plan-compaction.js')
  const { DEFAULT_COMPACTOR_CONFIG } = await import('../lib/compactor/config.js')
  const ids = rows(46, i => String(i + 400))
  const page = { pullRequestIds: ids, nextToken: ' opaque  下一页\n"token" \\  ' }
  const original = JSON.stringify(page, null, 4).replace('{\n', '{\n    "n": 90123456789012345678.12e+10,\n    "zero": -0,\n')
  const expected = JSON.stringify(page).replace('{', '{"n":90123456789012345678.12e+10,"zero":-0,')
  for (const command of ['aws codecommit list-pull-requests --repository-name demo', 'curl -fsSL https://example.test/ids']) {
    const route = match(command)
    const plan = extra => planCompaction({
      wasm, original, match: route, render: out => out,
      source: {tool:'bash', exitCode:0, stdout:original, stderr:'', ...extra},
      config: { ...DEFAULT_COMPACTOR_CONFIG, mode:'active' }, recallAvailable: false,
      context: {callId: 'api', sessionId:'one', tool:'bash'},
    })
    const result = plan()
    assert.equal(result.text, expected, command)
    assert.equal(result.facts.format, 'json-compact')
    assert.equal(result.prepared, undefined)
    for (const extra of [{exitCode:1}, {stderr:'warning'}, {stdout:'<html>not JSON</html>'}, {stdout:original.slice(0, -2)},
      {stdout:original.replace('{\n', '{\n"z":true,"\\u007a":false,\n')}]) assert.equal(plan(extra).text, undefined)
  }
  // Explicit JSON from older families stays on the existing TOON policy.
  assert.equal(transform('json-toon-v1', original).decision, 'keep')
})


test('command checks share live routing and platform evidence without returning user input or running commands', async () => {
  const { explainCommand } = await import('../lib/compactor/command-preview.js')
  const context = { platform: 'linux', hostVersion: '0.4.0-rc.1' }
  const check = (command, tool = 'bash', host = context) => explainCommand({ command, tool }, host)
  for (const [command, category, canRecall] of [
    ['git show HEAD', 'git', true],
    ['git diff', 'git', true],
    ['cat worker.log', 'generic', false],
    ['find src -type f', 'navigation', false],
    ['pytest -q', 'test', true],
    ['curl -fsSL https://example.test/data', 'data', false],
  ]) {
    assert.deepEqual(check(command), { state: 'candidate', category, mayRequireRecall: canRecall }, command)
  }
  assert.equal(check('git diff --stat').state, 'protected')
  assert.equal(check('git show HEAD:src/main.js').state, 'protected')
  assert.equal(check('cat worker.log', 'pwsh').state, 'protected')
  assert.equal(check('echo hello').state, 'generic')
  assert.equal(check('a-random-process').state, 'unmatched')
  assert.equal(check('find src -type f', 'bash', { ...context, platform: 'darwin' }).state, 'unverified')
  assert.equal(check('rg -n foo src', 'bash', { ...context, hostVersion: null }).state, 'unverified')
  for (const command of [' ', 'a'.repeat(4097), 'git log\npwd', 'git\0log', null, ['git status']]) {
    assert.deepEqual(check(command), { state: 'invalid' })
  }
  for (const tool of ['mcp__demo', 'job_output', '', 'powershell', 'Bash', 'read']) {
    assert.deepEqual(check('git diff', tool), { state: 'invalid' })
  }
  for (const cmd of ['git log -- private-argument', 'cat private-argument', 'tail private-argument.log',
    'curl -s https://example.test/private-argument', 'echo $(unknown-private-argument)']) {
    assert.doesNotMatch(JSON.stringify(check(cmd)), /private-argument/)
  }
  assert.deepEqual(explainCommand(null, context), { state: 'invalid' })
})


test('calendar analytics split modes, count recall-only dates, and never add incompatible estimates', async () => {
  const { compactorTrends } = await import('../lib/compactor/trends.js')
  const daily = rows(186, i => ({
    date: new Date(Date.UTC(2026, 0, 5 - 185 + i)).toISOString().slice(0, 10),
    observed: false,
  }))
  const active = {
    observed: true, activeCalls: 2, replaced: 1,
    rawBytes: 500, afterBytes: 360, savedBytes: 140, savedTokens: 36,
    metrics: { activeEstimators: ['default'] },
  }
  // Wed 31 Dec + Thu 1 Jan in the same week, separate months.
  Object.assign(daily.at(-6), active, { metrics: { activeEstimators: ['legacy'] } })
  Object.assign(daily.at(-5), active)
  Object.assign(daily.at(-4), {
    observed: true, shadowCalls: 1, shadowMatches: 1,
    shadowRawBytes: 300, shadowAfterBytes: 200, shadowSavedBytes: 100, shadowSavedTokens: 25,
    metrics: { shadowEstimators: ['default'] },
  })
  Object.assign(daily.at(-3), { observed: true, recallCalls: 1, recallBytes: 301, recallRequestBytes: 19 })
  Object.assign(daily.at(-1), active, { savedTokens: null, savedBytes: null })
  const result = compactorTrends(daily)
  assert.deepEqual(result.daily, daily.slice(-14))
  assert.equal(result.weekly.length, 8)
  assert.equal(result.monthly.length, 6)
  const week = result.weekly.at(-2)
  assert.equal(week.date, '2025-12-29')
  assert.equal(week.endDate, '2026-01-04')
  assert.equal(week.activeCalls, 4)
  assert.equal(week.replaced, 2)
  assert.equal(week.savedBytes, 280)
  assert.equal(week.savedTokens, null)
  assert.equal(week.shadowSavedTokens, 25)
  assert.equal(week.netSavedBytes, -40)
  assert.equal(week.recallCalls, 1)
  assert.equal(week.shadowCalls, 1)
  assert.equal(result.monthly.at(-2).savedTokens, 36)
  assert.equal(result.monthly.at(-1).date, '2026-01-01')
  assert.equal(result.monthly.at(-1).endDate, '2026-01-05')
  assert.equal(result.monthly.at(-1).netSavedBytes, null)
  assert.equal(result.weekly[0].savedBytes, null)
  assert.equal(result.weekly[0].observed, false)
  assert.equal(result.weekly[0].activeCalls, null)
  assert.equal(result.weekly.at(-1).savedTokens, null)
  assert.equal(result.weekly.at(-1).shadowSavedTokens, null)
  assert.equal(result.weekly.at(-1).netSavedBytes, null)
})


test('shared columns are factored only after checking all aligned rows, even the final failure', () => {
  const header = 'NAMESPACE    NAME             READY    STATUS             RESTARTS   AGE'
  const pods = rows(32, i => `production   report-${i}       1/1      Running            0          14d`)
  pods[31] = 'production   report-31      0/1      CrashLoopBackOff   7          14d'
  const body = [header, ...pods].join('\n')
  const result = transform('kubectl-v1', body)
  assert.equal(result.decision, 'replace')
  assert.ok(result.losses.length, 'table transformations always require original recovery')
  const compact = result.streams.stdout
  assert.match(compact, /\[all rows\].*NAMESPACE=production.*AGE=14d/)
  assert.match(compact, /report-31 \| 0\/1 \| CrashLoopBackOff \| 7/)
  assert.equal(compact.match(/production/g)?.length, 1)
  assert.equal(compact.match(/report-\d+/g)?.length, 32)
  assert.doesNotMatch(compact, /STATUS=Running/)
  for (const ambiguous of [
    body.replace('Running', 'Running  unverified'),
    body.replace('1/1', '   '),
    body.replace('STATUS', 'READY '),
    body.replace('report-31', 'report-|31'),
  ]) {
    const view = transform('kubectl-v1', ambiguous)
    assert.doesNotMatch(view.streams?.stdout ?? '', /\[all rows\]/)
  }
})

test('factoring repeated ISO dates preserves each complete time and message', () => {
  for (const join of ['T', ' ']) {
    const log = rows(44, i => `2026-12-29${join}22:30:${String(i).padStart(2, '0')}Z waiting for the test fixture to finish`).join('\n')
    const encoded = transform('line-runs-v1', log).streams.stdout
    assert.equal(decodeLines(encoded), log)
    assert.ok(encoded.includes('22:30:43Z'))
    assert.equal(encoded.split('2026-12-29').length, 2)
  }
})


test('restore summaries keep per-project duration, warning order and both Windows and POSIX folders', () => {
  const items = (prefix, clock) => rows(12, i => `  Restored ${prefix}component-${i}.csproj (in ${clock(i)} ms).`)
  const input = [...items('/repo/libs/mobile/', () => 12), 'warning: project clock drift',
    ...items('D:\\tools\\message center\\', i => 30 + i), '  Completed 24 projects.'].join('\n')
  const res = transform('cli-report-v1', input, { variant: 'restore' })
  assert.equal(res.decision, 'replace')
  assert.ok(res.losses?.length > 0)
  const text = res.streams.stdout
  assert.equal(text.split('/repo/libs/mobile/').length, 2)
  assert.equal(text.split('D:\\tools\\message center\\').length, 2)
  assert.equal(text.split('12 ms').length, 2)
  assert.ok(text.indexOf('warning: project clock drift') > text.indexOf('component-11.csproj'))
  assert.ok(text.indexOf('warning: project clock drift') < text.indexOf('D:\\tools\\message center\\'))
  for (let i = 0; i < 12; i++) assert.ok(text.includes('component-' + i + '.csproj (in ' + (30 + i) + ' ms).'))
  assert.ok(text.endsWith('  Completed 24 projects.\n'))
})

test('Nix isolates system-specific package lists and preserves multiline descriptions', () => {
  const group = arch => rows(20, i => `* legacyPackages.${arch}.app-${i} (1.0)\n    Tool v${i}`).join('\n')
  const input = [group('x86_64-linux'), '    More details', 'warning: evaluation deferred', group('aarch64-darwin')].join('\n')
  const res = transform('cli-report-v1', input, { variant: 'nix' })
  assert.equal(res.decision, 'replace')
  const text = res.streams.stdout
  for (const arch of ['x86_64-linux', 'aarch64-darwin']) assert.equal(text.split(arch).length, 2)
  assert.equal(text.split('app-19 (1.0)').length, 3)
  assert.match(text, /Tool v19\n[ ]+More details\nwarning: evaluation deferred/)
  assert.equal(transform('cli-report-v1', input, { variant: 'nix', exitCode: 1 }).decision, 'keep')
})

test('generated log groups round-trip across fragment boundaries and partial final records', () => {
  const fragments = ['0', '😸', '🦉', '', '\t中', '🙂\u0301', '@prefix 10 "z"', '\\path/😀', '    ', 'مرحبا']
  let replaced = 0
  for (let i = 0; i < 100; i++) {
    const eol = i & 1 ? '\r\n' : '\n'
    const prefix = ['request queued from microservice #', '1926-02-11T01:30:00.000Z ', '2026-11-08 ', ''][i % 4]
    const suffix = [' repo sync finished successfully', '', ' | response from dispatch/文档队列'][i % 3]
    const parts = rows(64 + i, j => prefix + fragments[(j + i) % fragments.length] + suffix)
    const input = [
      ...rows(12, () => 'service waited for connection 🔗'), '', ...parts, '', 'ERROR: 末行超时', prefix + suffix,
    ].join(eol) + (i & 4 ? eol : '')
    const res = transform('line-runs-v1', input)
    if (!prefix) {
      // Fragments that look like control records at column zero are protected.
      assert.equal(res.decision, 'keep')
      continue
    }
    assert.equal(res.decision, 'replace', 'case ' + i)
    replaced++
    assert.equal(decodeLines(res.streams.stdout), input, 'case ' + i)
    assert.ok(Buffer.byteLength(res.streams.stdout) < Buffer.byteLength(input))
  }
  assert.equal(replaced, 75)
})

test('binary match notices stay literal between searchable groups, not as file hits', () => {
  for (const eol of ['\n', '\r\n']) {
    const hits = rows(26, i => 'lib/compactor/core/index.js:' + (i+1) + ':export function symbol' + i + '()')
    const notice = 'Binary file lib/compactor/core.wasm matches'
    const input = [...hits, notice, ...hits].join(eol)
    const result = transform('search-paths-v1', input)
    assert.equal(result.decision, 'replace')
    assert.equal(decodeNavigationDisplay(result.streams.stdout), input)
    assert.ok(result.streams.stdout.includes('@end' + eol + notice + eol))
    for (const malformed of ['Binary file matches', 'Binary file  matches', 'Binary file lib/a\x1b matches', 'unexpected']) {
      assert.equal(transform('search-paths-v1', input.replace(notice, malformed)).decision, 'keep')
    }
  }
})

test('wc shares a directory only within its contiguous run and preserves the total and filename bytes', () => {
  const variant = match('wc -l src/client/components/*.ts').variant
  const paths = rows(25, i => '  ' + i + ' src/client/components/007 ' + i + '.ts')
  const input = [...paths, '    90 other/application.ts', ...paths, '  690 total'].join('\n')
  const out = transform('cli-report-v1', input, {variant}).streams.stdout
  assert.equal(out.split('src/client/components/').length - 1, 2)
  assert.ok(out.includes('24 007 24.ts\n90 other/application.ts\n'))
  assert.ok(out.endsWith('24 007 24.ts\n690 total\n'))
  assert.equal(transform('cli-report-v1', input.replace('  690 total', '  malformed'), {variant}).decision, 'keep')
})

test('a single extension on a flat ls result round-trips, even with dots and non-ASCII names', () => {
  const { variant } = match('ls -1 app/lib/model')
  for (const eol of ['\r\n', '\n']) {
    for (const tail of ['', eol]) {
      const names = ['文件.a.dart', '界 面.dart', 'a.dart', 'a.dart', ...rows(50, i => 'model_' + i + '.dart')]
      const input = names.join(eol) + tail
      const out = transform('file-list-v1', input, {variant})
      assert.equal(out.decision, 'replace')
      assert.equal(decodeNavigationDisplay(out.streams.stdout), input)
      assert.equal(out.streams.stdout.split('.dart').length - 1, 1)
      for (const extra of ['a.json', '.dart', '@end.dart', 'bad\tfile.dart', 'two names .dart']) {
        assert.equal(transform('file-list-v1', extra + eol + input, {variant}).decision, 'keep', extra)
      }
      assert.equal(transform('file-list-v1', input).decision, 'keep', 'no implicit change on old file-list templates')
    }
  }
})

test('diagnostic stderr and container logs stay on their original streams with the real exit status', () => {
  const warning = rows(35, i => '[warn] src/client/components/last-path/path-' + i + '.ts').join('\n')
    + '\n[warn] Code style issues found in 35 files.\n'
  const logs = rows(40, i => 'api-1 | completing operation from queue step ' + i).join('\n') + '\n'
  for (const tool of ['bash', 'pwsh']) {
    for (const cmd of ['prettier --check src', 'ruff format --check .', 'shellcheck src/*.sh', 'vendor/bin/phpstan analyse']) {
      const {filter, variant} = match(cmd, tool)
      assert.equal(filter, 'line-runs-v1', cmd)
      const input = 'Checking formatting...\n'
      const res = transform(filter, input, {tool, variant, exitCode: 1, stderr:warning})
      assert.equal(res.decision, 'replace', cmd)
      assert.equal(res.streams.stdout, input)
      assert.equal(decodeLines(res.streams.stderr), warning)
      assert.ok(res.streams.stderr.endsWith('[warn] Code style issues found in 35 files.\n'))
      assert.equal(transform(filter, logs, {tool, variant, exitCode:2, stderr:warning}).decision, 'keep')
    }
    for (const cmd of ['docker logs web', 'docker compose logs', 'kubectl logs api']) {
      const {filter, variant} = match(cmd, tool)
      assert.equal(filter, 'line-runs-v1', cmd)
      const res = transform(filter, logs, {tool, variant, stderr:warning})
      assert.equal(res.decision, 'replace')
      assert.equal(decodeLines(res.streams.stdout), logs)
      assert.equal(decodeLines(res.streams.stderr), warning)
      assert.equal(res.facts.lossless, true)
      assert.equal(transform(filter, logs, {tool, variant, exitCode:1, stderr:warning}).decision, 'keep')
      for (const extra of ['@repeat 5\n', '\u001b[31mBAD\n', 'reserved\0value', 'mixed\r\nprefix\n']) {
        assert.equal(transform(filter, logs, {tool, variant, stderr:extra + warning}).decision, 'keep')
      }
    }
  }
})
