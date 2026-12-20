import type { ToolDefinition, ToolResult, ToolResultView } from '@deepseek-ai/dsh-tools'
import { parseToolArguments } from '../../core/transcript/messages.js'
import type { ToolResolvers } from '../../core/transcript/types.js'

export interface ToolRegistryLike {
  get(name: string, scope?: unknown, toolSet?: unknown): ToolDefinition | undefined
}

const CALL_CARDS = new Set(['generic', 'terminal', 'diff'])
const RESULT_CARDS = new Set(['generic', 'terminal', 'diff', 'search', 'read', 'web'])

function validDefinition(definition: ToolDefinition | undefined): definition is ToolDefinition {
  return definition !== undefined && typeof definition === 'object'
}

/**
 * Build the presenter bridge used by the transcript fold. A missing registry,
 * missing tool, or throwing presenter always degrades to undefined; the caller
 * then renders the generic card instead of losing the tool event.
 */
export function createToolResolvers(tools: ToolRegistryLike | undefined, agent: unknown): ToolResolvers {
  if (tools === undefined) return {}

  const get = (name: string): ToolDefinition | undefined => {
    try {
      const definition = tools.get(name, agent)
      return validDefinition(definition) ? definition : undefined
    } catch {
      return undefined
    }
  }

  return {
    call(name, rawArguments) {
      const definition = get(name)
      if (definition?.presentCall === undefined) return undefined
      try {
        const view = definition.presentCall(parseToolArguments(rawArguments))
        if (view === undefined || !CALL_CARDS.has(view.card)) return undefined
        return view
      } catch {
        return undefined
      }
    },
    result(name, rawArguments, result) {
      const definition = get(name)
      if (definition?.presentResult === undefined) return undefined
      const toolResult: ToolResult = {
        content: [...result.content] as unknown as ToolResult['content'],
        isError: result.isError,
        ...(result.meta === undefined ? {} : { meta: result.meta as ToolResult['meta'] }),
      }
      try {
        const view: ToolResultView | undefined = definition.presentResult(parseToolArguments(rawArguments), toolResult)
        if (view === undefined || !RESULT_CARDS.has(view.card)) return undefined
        return view
      } catch {
        return undefined
      }
    },
  }
}
