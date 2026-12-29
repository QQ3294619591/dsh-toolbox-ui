// Order and denominators mirror rtk-ai/rtk v1.4.0, docs/guide/resources/
// what-rtk-covers.md (command rows, not the global flags table). Local,
// deterministic fixtures for DSH post-execute. No CLI or paid model calls.
const lines = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('\n')
const sample = (stdout, mustContain, exitCode = 0, stderr = '') => ({ stdout, stderr, exitCode, mustContain })
const table = (header, row) => header + '\n' + lines(26, row)

export function rtkScenarios(fixtures) {
  const base = Object.fromEntries(fixtures.map(fx => [fx.filter, fx]))
  const view = subject => sample(
    'title:\t' + subject + '\nstate:\tOPEN\nnumber:\t314\n--\n' +
    lines(15, i => '### Change ' + i + '\n' + '-'.repeat(36) + '\nstep ' + i + '\n'),
    [subject, '314', 'step 14'])
  const logs = sample('started\n' + lines(50, i =>
    `2026-12-27T10:07:${String(i).padStart(2, '0')}Z waiting for the database migration lock`) +
    '\nWARN lease lost\nfinished', ['migration lock', '10:07:49', 'WARN lease lost', 'finished'])
  const report = sample('package.json: missing a dependency\n' +
    lines(28, i => `    modified:   packages/reports/transaction-history/shared/report-${i}.ts`),
    ['missing a dependency', 'report-', '27.ts'])
  const files = base['file-list-v1']
  const search = base['search-paths-v1']
  const json = base['json-toon-v1']
  const cargo = base['cargo-check-v1']
  const cases = [
    ['git status', base['git-status-v1']],
    ['git log', base['git-log-v1']],
    ['git diff', base['git-diff-v1']],
    ['git show HEAD', base['git-show-v1']],
    ['git stash list', sample(lines(24, i => `stash@{${i}}: WIP on feature/checkout/mobile: 1234abc step-${i}`), ['WIP on feature/checkout/mobile', '23: 1234abc step-23'])],
    ['git ls-tree -r --name-only HEAD', files],
    ['gh pr view 314', view('Patch 314')],
    ['gh pr checks 314', sample(lines(18, i => `lint:${i}                         pass            1m0s                  https://example.org/runs/${i}`)
      + '\napi-test                       fail            1m2s                  https://example.org/runs/42', ['api-test', 'fail', 'runs/42'], 1)],
    ['gh run list', sample(lines(24, i => `completed        success              deploy-${i}                   main                 push            ${1000+i}`), ['deploy-23', '1023'])],
    ['gh issue view 314', view('Issue 314')],
    ['gt log', sample(lines(35, i => `│  ◯  feature/transaction-history/reporting-layer-${i}`), ['feature/transaction-history', '34'])],
    ['gt status', report],
    ['cargo test', base['cargo-test-v1']],
    ['cargo build', cargo], ['cargo check', cargo], ['cargo clippy', cargo],
    ['jest', base['jest-v1']], ['vitest run', base['vitest-v1']],
    ['tsc --noEmit', base['tsc-v1']], ['eslint src', base['eslint-v1']],
    ['pnpm list', sample('dependencies:\n' + lines(35, i => `@company/shared-components/transaction-${i} 1.4.${i}`), ['dependencies:', '@company', '1.4.34'])],
    ['pnpm outdated', sample(table('Package                    Current          Wanted            Latest           Location',
      i => `widget-${i}                 1.0.0            1.2.0             2.0.0            node_modules/widget-${i}`), ['widget-25', '2.0.0'])],
    ['next build', sample('Route (app)                               Size     First Load JS\n' +
      lines(15, i => `Generating static pages (${i}/15)\n├ ○ /product-${i}                           13 kB          115 kB`), ['/product-14', '115 kB'])],
    ['ng build', sample(table('Initial chunk files           | Names        |  Raw size',
      i => `chunk-${i}.js                    | main-${i}                |  ${i+1}.01 kB`) + '\nWarning: exceeded budget', ['chunk-25.js', '26.01 kB', 'Warning: exceeded budget'])],
    ['prisma migrate deploy', sample(lines(24, i => `Applying migration '202612${i}_add_table_${i}'`)
      + '\nAll migrations have been successfully applied.', ['20261223_add_table_23', 'successfully applied'])],
    ['playwright test', base['js-e2e-test-v1']],
    ['pytest', base['pytest-v1']], ['ruff check', base['ruff-v1']],
    ['mypy src', base['python-types-v1']], ['pip install backend', base['pkg-manager-v1']],
    ['go test ./...', base['go-test-v1']], ['golangci-lint run', base['go-diag-v1']],
    ['go build ./...', sample('', ['undefined: example19'], 1,
      '# demo\n' + lines(20, i => `internal/services/reports/reporting.go:${i+1}:9: undefined: example${i}`))],
    ['rspec', base['test-progress-v1']],
    ['rubocop', sample('Inspecting 500 files\n' + '.'.repeat(500) + '\n500 files inspected, no offenses detected', ['500 files inspected'])],
    ['rake test', sample('Run options: --seed 823\n' + '.'.repeat(540) + '\n540 runs, 550 assertions, 0 failures, 0 errors, 0 skips', ['--seed 823', '540 runs'])],
    ['dotnet build', sample(lines(16, i => `/workspace/project/App.cs(${i+1},10): error CS0103: Unknown name var${i} [/workspace/project/App.csproj]`)
      + '\nBuild FAILED.\n    0 Warning(s)\n    16 Error(s)\n', ['CS0103', 'var15'], 1)],
    ['dotnet restore', sample(lines(30, i => `  Restored /workspace/app/project-${i}.csproj (in 203 ms).`), ['project-29.csproj', '203 ms'])],
    ['docker ps', base['docker-v1']],
    ['docker images', sample(table('REPOSITORY                     TAG                IMAGE ID               CREATED                    SIZE',
      i => `backend-${i}                     latest             a817bd9b1f${i}           2 days ago                 310MB`), ['backend-25', '310MB'])],
    ['docker logs api', logs],
    ['docker compose ps', sample(table('NAME                    IMAGE                 SERVICE             STATUS                    PORTS',
      i => `web-${i}                    app:1.2               web                 Up 3 hours                 0.0.0.0:${8080+i}->80/tcp`), ['web-25', '8105->80/tcp'])],
    ['docker compose logs app', logs],
    ['docker compose build', sample('', ['naming to docker.io/library/demo', '19 cached'], 0,
      lines(19, i => `#${i+1} [stage ${i+1}/19] RUN echo ${i}\n#${i+1} CACHED`) + '\n#20 naming to docker.io/library/demo done\n#20 DONE 0.0s')],
    ['kubectl get pods -A', base['kubectl-v1']], ['kubectl logs deployment/api', logs],
    ['make', base['native-build-v1']],
    ['ls -1 src/components/settings/account/*.ts', files], ['find src -type f', files],
    ['grep -nH export src/*.ts', search], ["ast-grep run -p 'export const $A = $B' -l ts src", search],
    ['diff -rq previous current', sample(lines(20, i => `Only in current/src/components/dashboard: file-${i}.ts`), ['Only in current', '19.ts'], 1)],
    ['wc -lwm src/*.ts', sample(lines(50, i => `    ${i+1}     ${i+2}     ${i+3} src/file-${i}.ts`) + '\n 1275  1325  1375 total', ['[next 50 files in src/]', '50 51 52 file-49.ts', '1275 1325 1375 total'])],
    ['cat server.log', logs], ['head -n 52 app.log', logs], ['tail -n 52 app.log', logs],
    ['aws codecommit list-pull-requests --repository-name demo', sample(JSON.stringify({
      pullRequestIds: Array.from({length: 48}, (_, i) => String(400 + i)),
      nextToken: 'page-cursor-for-more-results',
    }, null, 4), ['pullRequestIds', '"400"', '"447"', 'page-cursor-for-more-results'])],
    ['psql -c "select * from demo"', sample(' id |                 description                 | value\n----+---------------------------------------------+-------\n' +
      lines(30, i => ` ${i} | widget-${i}                                 | 000${i}`) + '\n(30 rows)', ['widget-29', '00029', '(30 rows)'])],
    ['curl -fsSL https://example.test/pulls', json],
    ['helm list', sample(table('NAME                     NAMESPACE                 REVISION             STATUS                 CHART',
      i => `cart-${i}                   payments                  1                    deployed               checkout-${i}`), ['cart-25', 'checkout-25'])],
    ['terraform plan', base['terraform-v1']],
    ['nix search nixpkgs dns', sample(lines(32, i => `* legacyPackages.x86_64-linux.dns-${i} (1.0)\n    DNS client ${i}`), ['dns-31', 'DNS client 31'])],
  ]
  return cases.map(([command, fixture]) => ({ command, ...fixture }))
}
