// Only fixed labels leave this projection. A reason can include a trap message,
// a template can be missing on old lines, and an MCP tool name is user-chosen.
const PROGRAMS = new Set((
  'git rg grep ls find fd ast-grep diff wc cat head tail cargo go golangci-lint node pytest vitest jest playwright mocha ' +
  'dotnet tsc eslint biome oxlint ruff mypy pyright basedpyright pnpm npm yarn bun pip uv vite next webpack tsup ng prisma ' +
  'docker kubectl helm gh gt terraform tofu aws curl psql nix rspec rubocop rake phpunit pest paratest ctest ' +
  'maven gradle gcc g++ clang clang++ cc c++ make cmake df du prettier shellcheck yamllint hadolint markdownlint ' +
  'phpstan pint ecs sqlfluff ty turbo nx xcodebuild swift mix brew bundle composer poetry'
).split(' '))
const COMMON = new Map([
  ['rg:files', 'rg --files'], ['pwsh:select-string', 'Select-String'],
  ['git:ls-tree-names', 'git ls-tree'], ['git:stash-list', 'git stash list'],
  ['docker:compose-logs', 'docker compose logs'], ['docker:compose-build', 'docker compose build'],
  ['docker:compose-ps', 'docker compose ps'], ['node:test', 'node --test'],
  ['mcp:json-toon', 'MCP'], ['shell:json-toon', 'Shell JSON'], ['shell:terminal-clean', 'Shell'],
])

function commandLabel(template) {
  if (COMMON.has(template)) return COMMON.get(template)
  if (typeof template !== 'string') return 'other'
  const [program, sub] = template.split(':')
  if (!PROGRAMS.has(program)) return 'other'
  if (['git', 'cargo', 'go', 'docker', 'kubectl', 'dotnet'].includes(program)
    && /^(?:log|diff|status|show|grep|ls-files|ls-tree|test|check|build|clippy|vet|ps|images|logs|get|events|restore)$/.test(sub)) return program + ' ' + sub
  return program
}

export function keptGroup(reason) {
  if (/^(?:sidecar-|recall-|recovery-)/.test(reason)) return 'recovery'
  if (/^(?:non-clean-output|truncated-output|spill-reference|binary-output|tool-error|job-incomplete|non-transformable-outcome|renderer-roundtrip-mismatch|input-exceeds)/.test(reason)) return 'incomplete'
  if (reason === 'filter-not-admitted') return 'compatibility'
  if (/^(?:insufficient-|not-smaller|no-token-gain|small-|no-cleaning-gain|no-line-runs|empty-)/.test(reason)) return 'small'
  if (/^(?:protected-reader|job-output-protected|remote-exec-host|unsupported-output-format|unsupported-path-format|non-run-flag)|-bypass-flag$/.test(reason)) return 'protected'
  if (/^(?:ambiguous-|no-matching-template|shell-control-operator|unclosed-quote|unrecognized-|not-json|no-uniform-table)/.test(reason)) return 'unmatched'
  return 'other'
}

export function createInsights() {
  return { active: { commands: {}, kept: {} }, shadow: { commands: {}, kept: {} } }
}

export function addInsight(insights, entry, bytes) {
  if (entry.mode !== 'active' && entry.mode !== 'shadow') return
  const { commands, kept } = insights[entry.mode]
  if (entry.decision === 'bypass') {
    const key = keptGroup(entry.reason)
    const row = kept[key] ??= { count: 0, bytes: 0 }
    row.count++
    if (!bytes) row.bytes = null
    else if (row.bytes !== null) row.bytes += bytes.raw
    return
  }
  const label = commandLabel(entry.templateId)
  const row = commands[label] ??= { count: 0, bytes: 0 }
  row.count++
  if (!bytes) row.bytes = null
  else if (row.bytes !== null) row.bytes += bytes.saved
}
