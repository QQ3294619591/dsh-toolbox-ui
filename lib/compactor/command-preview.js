// ADR 0032. Only classify the command against the shipped registry. A preview
// has no session, executor, WASM, audit log or sidecar. Return fixed labels only.
import { keptGroup } from './insights.js'
import { matchCommandTemplate } from './matcher.js'
import { filtersMayRequireSidecar } from './plan-compaction.js'
import { getFilterAdmission, getFilterSpec, SUPPORTED_FILTERS } from './registry.js'

export function explainCommand(payload, admissionContext) {
  const { tool, command } = payload ?? {}
  if (!['bash', 'pwsh'].includes(tool) || typeof command !== 'string'
      || command.length > 4096 || !command.trim() || /[\0\r\n]/.test(command)) {
    return { state: 'invalid' }
  }
  const result = matchCommandTemplate(tool, command, SUPPORTED_FILTERS)
  if (!result.matched) {
    return { state: keptGroup(result.reason) === 'protected' ? 'protected' : 'unmatched' }
  }
  const { templateId } = result
  const admitted = result.filters.filter(filter =>
    getFilterAdmission(filter, { ...admissionContext, tool, templateId }).activeAllowed)
  if (!admitted.length) return { state: 'unverified' }
  return {
    state: templateId.startsWith('shell:') ? 'generic' : 'candidate',
    category: getFilterSpec(admitted[0]).category,
    mayRequireRecall: filtersMayRequireSidecar(admitted),
  }
}
