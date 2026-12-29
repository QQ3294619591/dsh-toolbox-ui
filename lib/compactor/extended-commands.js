// ADR 0032. These templates consume an already completed command. They never
// construct a second command, run a wrapper, or fall through to generic cleanup.
const LINES = 'line-runs-v1'
const REPORT = 'cli-report-v1'
const TEST = 'test-progress-v1'
const JSON_TABLE = 'json-toon-v1'

const RUNNERS = new Set(['pnpm', 'npm', 'yarn', 'bun'])
const rejected = { matched: false, reason: 'unsupported-output-format' }

function route(templateId, filters, variant) {
  return { templateId, filters, args: [], ...(variant ? { variant } : {}) }
}

function report(id, variant) {
  return route(id, [REPORT, LINES], variant)
}

function optionValue(args, i) {
  return args[i + 1] && !args[i + 1].startsWith('-')
}

// Only consume known value options. Otherwise a format switch can be
// mistaken for the value of the preceding option. Unknown modes stay raw.
function options(args, flags = [], valued = []) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('-') || flags.includes(arg)) continue
    const eq = arg.indexOf('=')
    if (!valued.includes(eq < 0 ? arg : arg.slice(0, eq))) return false
    if (eq >= 0) {
      if (eq === arg.length - 1) return false
    } else if (optionValue(args, i)) i++
    else return false
  }
  return true
}

function tests(program, args) {
  switch (program) {
    case 'rspec':
      return options(args, ['--fail-fast', '--only-failures', '--next-failure'],
        ['--example', '-e', '--tag', '-t', '--seed', '--order', '--pattern', '-P'])
    case 'rake':
      return args[0] === 'test' && args.slice(1).every(a => /^TEST=.+$/.test(a))
    case 'ctest':
      return options(args, ['--output-on-failure', '--rerun-failed', '--stop-on-failure'],
        ['--test-dir', '-C', '--build-config', '-R', '--tests-regex', '-E', '--exclude-regex',
          '-L', '--label-regex', '-LE', '--label-exclude', '-j', '--parallel', '--timeout'])
    case 'phpunit':
    case 'pest':
    case 'paratest':
      return options(args, ['--stop-on-failure', '--stop-on-error', '--no-coverage', '--parallel', '--ci'],
        ['--filter', '--testsuite', '--group', '--exclude-group', '--configuration', '-c', '--processes', '-p'])
    default:
      return false
  }
}

function logFile(program, args) {
  // One literal log, never a generic file reader, glob, byte range or stream.
  const path = args.at(-1)
  if (!path || path.startsWith('-') || !/^[\p{L}\p{N}._ /-]+\.log$/u.test(path)) return null
  if (args.length !== 1 && !(program !== 'cat' && args.length === 3
    && args[0] === '-n' && /^[1-9]\d*$/.test(args[1]))) return null
  return route(program + ':log', [LINES], 'log-file')
}

function apiJson(program, args) {
  if (program === 'curl') {
    const urls = args.filter(a => /^https?:\/\/[^\s{}[\]]+$/i.test(a))
    if (urls.length !== 1 || !args.every(a => a === urls[0] || /^-[fsSL]+$/.test(a)
      || ['--fail', '--silent', '--show-error', '--location'].includes(a))) return rejected
  } else if (program === 'aws') {
    if (!/^[a-z][a-z0-9-]*$/.test(args[0] ?? '') || !/^(?:list|describe|get)-[a-z0-9-]+$/.test(args[1] ?? '')
        || args.some(a => /^fileb?:/.test(a))
        || !options(args.slice(2), ['--no-paginate', '--no-cli-pager'],
          ['--region', '--max-items', '--page-size', '--bucket', '--prefix', '--repository-name',
            '--table-name', '--status', '--stack-name', '--cluster', '--name', '--instance-ids', '--filters'])) return rejected
  } else return null
  // No generic fallback if the body is HTML, an error or an arbitrary blob.
  return route(program + ':json', [JSON_TABLE], 'api-json')
}

export function logOutput(id, args) {
  if (!id.startsWith('docker:compose-') && !args.length) return rejected
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('-') || ['--timestamps', '-t', '--no-color', '--no-log-prefix', '--previous', '-p', '--all-containers', '--prefix'].includes(arg)) continue
    if (/^--(?:tail|since|until|since-time|container|namespace|context|selector|limit-bytes)=.+$/.test(arg)) continue
    if (/^(?:--(?:tail|since|until|since-time|container|namespace|context|selector|limit-bytes)|-[cnl])$/.test(arg) && optionValue(args, i)) {
      i++
      continue
    }
    return rejected
  }
  // Preserve both streams if line factoring works. Only the terminal
  // presentation fallback needs the original-output cache.
  return route(id, [LINES, 'terminal-clean-v1'], 'logs')
}

function posixReports(program, args) {
  if (['cat', 'head', 'tail'].includes(program)) return logFile(program, args)
  if (program === 'wc' && args.some(a => !a.startsWith('-'))
      && args.every(a => !a.startsWith('-') || /^-[clwmL]+$/.test(a))) {
    const fields = new Set(args.filter(a => a.startsWith('-')).map(a => a.slice(1)).join(''))
    return report('wc:counts', 'counts-' + (fields.size || 3))
  }
  if (program === 'diff' && args.length === 3 && /^-(?:rq|qr)$/.test(args[0])
      && args.slice(1).every(a => a && !a.startsWith('-'))) return route('diff:directories', [LINES], 'directory-diff')
  if (program === 'ls' && args.some(a => /^-[aAlhtSr]+l[aAlhtSr]*$|^-l[aAlhtSr]*$/.test(a))
      && args.every(a => !a.startsWith('-') || /^-[aAlhtSr]+$/.test(a))) return route('ls:long', [LINES])
  if (['df', 'du'].includes(program) && args.every(a => !a.startsWith('-') || /^-[ahkmsHT]+$/.test(a))) {
    return route(program + ':usage', [LINES])
  }
  return null
}

function extendedRunner(tokens) {
  if (tokens[0] === 'bundle' && tokens[1] === 'exec' && ['rspec', 'rubocop', 'rake'].includes(tokens[2])) return tokens.slice(2)
  let start = 0
  if (['npx', 'bunx'].includes(tokens[0])) start = 1
  if (RUNNERS.has(tokens[0])) start = tokens[1] === 'exec' ? 2 : 1
  if (start && ['ng', 'prisma', 'prettier', 'nx', 'turbo'].includes(tokens[start])) return tokens.slice(start)
  return tokens
}

export function matchExtendedCommand(tokens, tool) {
  const [raw, ...args] = extendedRunner(tokens)
  const program = raw.replace(/^(?:\.\/)?vendor\/bin\/(phpunit|pest|paratest|phpstan|pint|ecs)$/, '$1')
  const [sub, action] = args
  if (tool === 'bash') {
    const posix = posixReports(program, args)
    if (posix) return posix
  }
  if (program === 'curl' || program === 'aws') return apiJson(program, args)

  if (program === 'gt' && ['log', 'status'].includes(sub) && args.length === 1) {
    return route('gt:' + sub, [LINES, 'git-status-v1'])
  }
  if (program === 'psql') {
    for (let i = 0; i < args.length; i++) {
      if (!args[i].startsWith('-') || ['-X', '-q', '--no-psqlrc', '--quiet'].includes(args[i])) continue
      if (!['-c', '--command', '-d', '--dbname', '-U', '--username', '-p', '--port'].includes(args[i]) || !optionValue(args, i)) return rejected
      i++
    }
    return route('psql:table', [LINES], 'psql')
  }
  if (program === 'nix' && sub === 'search' && args.slice(1).every(a => !a.startsWith('-'))) return report('nix:search', 'nix')
  if (program === 'dotnet' && sub === 'restore') {
    return options(args.slice(1), ['--locked-mode', '--force', '--no-cache', '--disable-parallel', '--ignore-failed-sources'],
      ['--source', '-s', '--configfile', '--runtime', '-r']) ? report('dotnet:restore', 'restore') : rejected
  }
  if (program === 'ng' && sub === 'build') {
    return options(args.slice(1), ['--prod', '--aot', '--optimization'], ['--configuration', '-c', '--project'])
      ? report('ng:build', 'chunks') : rejected
  }
  if (program === 'prisma' && sub === 'migrate' && ['status', 'deploy', 'dev'].includes(action)) {
    return options(args.slice(2), [], ['--schema', '--name', '-n', '--config']) ? report('prisma:migrate', 'migrate') : rejected
  }
  if (RUNNERS.has(program) && ['ls', 'list'].includes(sub)) {
    return options(args.slice(1), ['--all', '-a', '--prod', '--production', '--dev', '--global', '-g', '--recursive', '-r'],
      ['--depth', '--filter', '--workspace']) ? route(program + ':list', [LINES]) : rejected
  }
  if (program === 'prettier') {
    const runs = ['--check', '-c', '--list-different', '-l']
    return args.some(a => runs.includes(a)) && options(args, runs, ['--config', '--ignore-path'])
      ? route('prettier:check', [LINES], 'diagnostics') : rejected
  }
  if (program === 'ruff' && sub === 'format') {
    return args.includes('--check') && options(args, ['--check'], ['--config', '--line-length', '--target-version'])
      ? route('ruff:format', [LINES], 'diagnostics') : rejected
  }
  if (program === 'rubocop' && options(args, ['-P', '--parallel'])) return route('rubocop:check', [LINES, TEST], 'rubocop')
  if (['rspec', 'rake', 'ctest', 'phpunit', 'pest', 'paratest'].includes(program)) {
    return tests(program, args) ? route(program + ':test', [TEST, LINES], program) : rejected
  }
  if (program === 'tofu' && sub === 'plan') {
    return options(args.slice(1), ['-no-color', '-refresh-only', '-destroy'], ['-var', '-var-file', '-input', '-target', '-refresh'])
      ? route('tofu:plan', ['terraform-v1', LINES]) : rejected
  }
  // Other recognized CLI families only get reversible line factoring.
  if (['shellcheck', 'yamllint', 'hadolint', 'markdownlint', 'phpstan', 'pint', 'ecs', 'sqlfluff', 'ty'].includes(program)) {
    return options(args, ['--no-progress', '--test'], ['--config', '--configuration', '--level', '--dialect'])
      ? route(program + ':diagnostics', [LINES], 'diagnostics') : rejected
  }
  if (program === 'xcodebuild') {
    return options(args, [], ['-scheme', '-project', '-workspace', '-configuration', '-destination', '-sdk', '-target'])
      ? route('xcodebuild:build', [LINES]) : rejected
  }
  if (['turbo', 'nx'].includes(program) || (program === 'swift' && sub === 'build')
    || (program === 'mix' && ['compile', 'format'].includes(sub))) {
    return options(args, ['--no-cache', '--force', '--check-formatted'], ['--filter', '--configuration', '-c', '--target', '--projects'])
      ? route(program + ':build', [LINES]) : rejected
  }
  if (['brew', 'bundle', 'composer', 'poetry'].includes(program) && ['install', 'update', 'upgrade', 'require'].includes(sub)) {
    return options(args.slice(1), ['--no-dev', '--no-interaction', '--no-progress', '--prefer-dist', '--frozen', '--no-root'])
      ? route(program + ':packages', [LINES]) : rejected
  }
  return null
}

export function matchExtendedGit(sub, args, globalArgs) {
  if (!['show', 'stash'].includes(sub)) return null
  for (let i = 0; i < globalArgs.length; i++) {
    if (globalArgs[i] === '-C' && optionValue(globalArgs, i)) i++
    else if (globalArgs[i] !== '--no-pager') return rejected
  }
  if (sub === 'show') {
    if (args.length > 1 || (args.length === 1 && !/^(?:HEAD|[a-fA-F0-9]{7,40})(?:[~^]\d*)*$/.test(args[0]))) {
      return { matched: false, reason: 'protected-reader' }
    }
    return route('git:show', ['git-show-v1'])
  }
  return args.length === 1 && args[0] === 'list' ? report('git:stash-list', 'stash') : rejected
}
