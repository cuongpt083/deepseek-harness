/**
 * Anthropic OAuth patcher proxy: pure request/response transforms plus a
 * loopback HTTP listener that forwards patched requests to the upstream
 * Anthropic endpoint and reverses the response.
 * @module @deepseek-ai/dsh-llm-patcher/proxy
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { constants as osConstants } from 'node:os'
import { randomUUID } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { createRouteDispatcher } from '@deepseek-ai/dsh-http-proxy'
import {
  TOOL_SEARCH_BM25_ENTRY,
  TOOL_SEARCH_BM25_TOOL_NAME,
  applyRules,
  buildMcpWireMaps,
  buildToolNameMaps,
  effectiveToolNameRules,
  fromCcMcpToolName,
  isAllowlistedToolName,
  isMcpToolName,
  mcpNameAllowed,
  renderTemplate,
  responseTextRules,
  responseToolInputRules,
  rulesByCategory,
  sanitizeMcpServerName,
  toCcMcpToolName,
  toolNameAllowed,
  type PatcherConfig,
  type PatcherRule,
} from './rules.ts'
import { createAnthropicSseReframer } from './sse.ts'

/** Patcher proxy failures. */
export class PatcherError extends HarnessError {
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'PatcherError'
  }
}

const DROPPED_UPSTREAM_HEADERS = new Set(['content-length', 'transfer-encoding', 'connection', 'content-encoding'])
const RETRYABLE_CONNECT_CODES = new Set(['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE'])
const UPSTREAM_CONNECT_MAX_RETRIES = 2
const UPSTREAM_HEADERS_TIMEOUT_MS = 600_000
const NETWORK_CODE_HINTS: Readonly<Record<string, string>> = {
  ENETUNREACH: 'network unreachable — no route to the internet',
  EHOSTUNREACH: 'host unreachable — no route to the internet',
  ENETDOWN: 'network interface is down',
  ENOTFOUND: 'DNS lookup failed',
  EAI_AGAIN: 'DNS lookup failed (temporary)',
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset by peer',
  ETIMEDOUT: 'connection timed out',
  EPIPE: 'connection closed while sending',
  UPSTREAM_HEADERS_TIMEOUT: 'upstream accepted the connection but never answered',
}

type JsonObject = Record<string, unknown>

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * Collect portable network error codes from an error and its cause chain.
 * @param error - thrown value.
 * @returns symbolic codes in discovery order.
 */
export function collectErrorCodes(error: unknown): string[] {
  const codes: string[] = []
  const seen = new Set<object>()
  const stack: unknown[] = [error]
  while (stack.length > 0) {
    const current = stack.pop()
    if (typeof current !== 'object' || current === null || seen.has(current)) continue
    seen.add(current)
    const record = current as { code?: unknown; errno?: unknown; cause?: unknown; osError?: unknown }
    if (typeof record.code === 'string' && record.code.length > 0 && !codes.includes(record.code)) {
      codes.push(record.code)
    }
    if (typeof record.errno === 'number') {
      const name = errnoName(record.errno)
      if (name !== undefined && !codes.includes(name)) codes.push(name)
    }
    if (record.cause !== undefined) stack.push(record.cause)
    if (record.osError !== undefined && record.osError !== current) stack.push(record.osError)
  }
  return codes
}

function errnoName(value: number): string | undefined {
  for (const [name, code] of Object.entries(osConstants.errno)) {
    if (code === value) return name.startsWith('WSA') ? name.slice(3) : name
  }
  return undefined
}

/**
 * Whether a failed upstream attempt is safe to retry before any response arrived.
 * @param error - thrown value.
 * @returns true for retryable connection failures.
 */
export function isRetryableConnectError(error: unknown): boolean {
  return collectErrorCodes(error).some(code => RETRYABLE_CONNECT_CODES.has(code))
}

/**
 * Translate an upstream failure into a user-actionable error type and message.
 * @param error - thrown value.
 * @param host - upstream host name.
 * @returns error type and message.
 */
export function describeUpstreamError(error: unknown, host: string): readonly [string, string] {
  const codes = collectErrorCodes(error)
  const primary = codes[0]
  if (primary !== undefined && NETWORK_CODE_HINTS[primary] !== undefined) {
    return ['network_error', `Cannot reach ${host}: ${codes.join('/')} (${NETWORK_CODE_HINTS[primary]}). Check your internet connection, VPN or DNS, then try again.`]
  }
  const base = error instanceof Error ? error.message : String(error)
  return ['proxy_error', codes.length > 0 ? `${base} [${codes.join('/')}]` : base]
}

function blocksStartWith(blocks: readonly JsonObject[], prefix: string): boolean {
  for (const block of blocks) {
    const text = stringValue(block.text)
    if (text !== undefined && text.startsWith(prefix)) return true
  }
  return false
}

const DEFERRED_MCP_HINT_HEADER = 'The following deferred MCP tools are available via `tool_search_tool_bm25` '
  + '(their schemas are not loaded until searched):'

/**
 * Apply system rules, then prepend identity and attribution anchors.
 * @param blocks - incoming system blocks.
 * @param rules - system rules.
 * @param options - anchors and deferred tool hint.
 * @returns transformed system blocks.
 */
export function transformSystemBlocks(
  blocks: readonly JsonObject[],
  rules: readonly PatcherRule[],
  options: {
    attributionTemplate: string
    claudeCodeVersion: string
    identityText?: string
    deferredMcpNames?: readonly string[]
  },
): JsonObject[] {
  const transformed: JsonObject[] = []
  for (const block of blocks) {
    const text = stringValue(block.text)
    if (text !== undefined) {
      const nextText = applyRules(text, rules)
      transformed.push(nextText === text ? block : { ...block, text: nextText })
    } else {
      transformed.push(block)
    }
  }
  const deferred = options.deferredMcpNames ?? []
  if (deferred.length > 0 && !transformed.some((block) => {
    const text = stringValue(block.text)
    return text !== undefined && text.includes(DEFERRED_MCP_HINT_HEADER)
  })) {
    const hint = `${DEFERRED_MCP_HINT_HEADER}\n${deferred.join('\n')}`
    const last = transformed.at(-1)
    const lastText = last === undefined ? undefined : stringValue(last.text)
    if (last !== undefined && lastText !== undefined) {
      const separator = lastText.length > 0 ? '\n\n' : ''
      transformed[transformed.length - 1] = { ...last, text: `${lastText}${separator}${hint}` }
    } else {
      transformed.push({ type: 'text', text: hint })
    }
  }
  const prefix: JsonObject[] = []
  const identity = options.identityText ?? ''
  if (identity.length > 0 && !blocksStartWith(transformed, identity)) {
    prefix.push({ type: 'text', text: identity })
  }
  if (options.attributionTemplate.length > 0 && !blocksStartWith(transformed, 'x-anthropic-billing-header')) {
    prefix.push({
      type: 'text',
      text: renderTemplate(options.attributionTemplate, { version: options.claudeCodeVersion }),
    })
  }
  return [...prefix, ...transformed]
}

function resolveRequestToolName(
  name: string,
  requestMap: Readonly<Record<string, string>>,
  options: { toolSearch: boolean; serverNames: readonly string[] },
): string {
  if (requestMap[name] !== undefined) return requestMap[name]
  if (options.toolSearch && isMcpToolName(name)) return toCcMcpToolName(name, options.serverNames)
  return name
}

function resolveResponseToolName(
  name: string,
  responseMap: Readonly<Record<string, string>>,
  options: { toolSearch: boolean; legacyMcpFallback?: boolean },
): string {
  if (responseMap[name] !== undefined) return responseMap[name]
  if (options.legacyMcpFallback === true && options.toolSearch && name.startsWith('mcp__')) {
    return fromCcMcpToolName(name)
  }
  return name
}

/**
 * Rename tools, clean descriptions, and apply tool-search deferral.
 * @param tools - incoming tool definitions.
 * @param rules - effective rules.
 * @param options - policy and MCP server names.
 * @returns transformed tool definitions.
 */
export function transformTools(
  tools: readonly JsonObject[],
  rules: readonly PatcherRule[],
  options: { toolSearch?: boolean; serverNames?: readonly string[] } = {},
): JsonObject[] {
  const toolSearch = options.toolSearch === true
  const serverNames = options.serverNames ?? []
  const nameRules = rulesByCategory(rules, 'tool_name')
  const descRules = rulesByCategory(rules, 'tool_desc')
  const [requestMap] = buildToolNameMaps(nameRules)
  const result: JsonObject[] = []
  let hasDeferredMcp = false
  let hasBm25 = false
  for (const raw of tools) {
    const patched: JsonObject = { ...raw }
    const name = stringValue(patched.name)
    const isMcp = name !== undefined && isMcpToolName(name)
    if (name === TOOL_SEARCH_BM25_TOOL_NAME) hasBm25 = true
    if (name !== undefined) {
      const mappedName = requestMap[name]
      if (mappedName !== undefined) patched.name = mappedName
      else if (toolSearch && isMcp) patched.name = toCcMcpToolName(name, serverNames)
    }
    const description = stringValue(patched.description)
    if (description !== undefined && descRules.length > 0) {
      patched.description = applyRules(description, descRules)
    }
    if (toolSearch && isMcp) {
      patched.defer_loading = true
      delete patched.cache_control
      hasDeferredMcp = true
    }
    result.push(patched)
  }
  if (toolSearch && hasDeferredMcp && !hasBm25) result.unshift({ ...TOOL_SEARCH_BM25_ENTRY })
  return result
}

/**
 * Curtail the outbound tools array according to the active tool policy.
 * @param tools - incoming tools.
 * @param options - policy lists and MCP server names.
 * @returns selected tools in declaration order.
 */
export function curtailTools(
  tools: readonly JsonObject[],
  options: {
    mcpAllow?: readonly string[]
    maxTools?: number
    nativeAllow?: readonly string[]
    deny?: readonly string[]
    toolSearch?: boolean
    serverNames?: readonly string[]
  } = {},
): JsonObject[] {
  const mcpAllow = options.mcpAllow ?? []
  const nativeAllow = options.nativeAllow ?? []
  const deny = options.deny ?? []
  const maxTools = options.maxTools ?? 0
  const toolSearch = options.toolSearch === true
  const serverNames = options.serverNames ?? []
  const selected: Array<readonly [boolean, JsonObject]> = []
  for (const tool of tools) {
    const name = stringValue(tool.name)
    if (name === undefined) continue
    if (deny.length > 0 && (toolNameAllowed(name, deny)
      || (isMcpToolName(name) && toolNameAllowed(toCcMcpToolName(name, serverNames), deny)))) {
      continue
    }
    if (isAllowlistedToolName(name)) {
      selected.push([false, tool])
    } else if (isMcpToolName(name)) {
      const allowed = (toolSearch && mcpAllow.length === 0)
        || mcpNameAllowed(name, mcpAllow)
        || mcpNameAllowed(toCcMcpToolName(name, serverNames), mcpAllow)
      if (allowed) selected.push([true, tool])
    } else if (toolSearch && nativeAllow.length === 0) {
      selected.push([false, tool])
    } else if (nativeAllow.length > 0 && toolNameAllowed(name, nativeAllow)) {
      selected.push([false, tool])
    }
  }
  const natives = selected.filter(([isMcp]) => !isMcp).length
  let budget = maxTools <= 0 ? selected.length - natives : Math.max(maxTools - natives, 0)
  const kept: JsonObject[] = []
  for (const [isMcp, tool] of selected) {
    if (isMcp) {
      if (budget <= 0) continue
      budget -= 1
    }
    kept.push(tool)
  }
  return kept
}

/**
 * Align a `tool_choice` with the curtailed and renamed tools array.
 * @param choice - incoming choice value.
 * @param requestMap - request tool-name map.
 * @param keptNames - names kept by curtailment, or undefined for the allowlist.
 * @param options - policy and MCP server names.
 * @returns adjusted choice, or undefined when the chosen tool was dropped.
 */
export function curtailToolChoice(
  choice: unknown,
  requestMap: Readonly<Record<string, string>>,
  keptNames: ReadonlySet<string> | undefined,
  options: { toolSearch?: boolean; serverNames?: readonly string[] } = {},
): unknown {
  if (!isRecord(choice) || choice.type !== 'tool') return choice
  const name = stringValue(choice.name)
  if (name === undefined) return choice
  const allowed = (candidate: string): boolean => keptNames !== undefined
    ? keptNames.has(candidate)
    : isAllowlistedToolName(candidate)
  if (!allowed(name) && !allowed(fromCcMcpToolName(name))) return undefined
  return {
    ...choice,
    name: resolveRequestToolName(name, requestMap, {
      toolSearch: options.toolSearch === true,
      serverNames: options.serverNames ?? [],
    }),
  }
}

function transformMessages(
  messages: readonly unknown[],
  requestMap: Readonly<Record<string, string>>,
  options: {
    toolSearch: boolean
    serverNames: readonly string[]
    availableWireToolNames?: ReadonlySet<string>
  },
): unknown[] {
  if (Object.keys(requestMap).length === 0 && !options.toolSearch) return [...messages]
  const transformed: unknown[] = []
  for (const rawMessage of messages) {
    if (!isRecord(rawMessage)) {
      transformed.push(rawMessage)
      continue
    }
    const content = rawMessage.content
    if (!Array.isArray(content)) {
      transformed.push(rawMessage)
      continue
    }
    const newBlocks: unknown[] = []
    let changed = false
    for (const rawBlock of content) {
      if (!isRecord(rawBlock)) {
        newBlocks.push(rawBlock)
        continue
      }
      let block = rawBlock
      if (block.type === 'tool_use') {
        const name = stringValue(block.name)
        if (name !== undefined) {
          const mapped = resolveRequestToolName(name, requestMap, options)
          if (mapped !== name) {
            block = { ...block, name: mapped }
            changed = true
          }
        }
        newBlocks.push(block)
      } else if (block.type === 'tool_search_tool_result') {
        const inner = block.content
        if (isRecord(inner)) {
          const refs = inner.tool_references
          if (Array.isArray(refs)) {
            const newRefs: JsonObject[] = []
            let refsChanged = false
            for (const rawRef of refs) {
              if (!isRecord(rawRef)) continue
              let ref = rawRef
              const rname = stringValue(ref.tool_name)
              if (rname !== undefined) {
                const mapped = resolveRequestToolName(rname, requestMap, options)
                if (options.availableWireToolNames !== undefined && !options.availableWireToolNames.has(mapped)) {
                  refsChanged = true
                  continue
                }
                if (mapped !== rname) {
                  ref = { ...ref, tool_name: mapped }
                  refsChanged = true
                }
              }
              newRefs.push(ref)
            }
            if (refsChanged) {
              block = { ...block, content: { ...inner, tool_references: newRefs } }
              changed = true
            }
          }
        }
        newBlocks.push(block)
      } else {
        newBlocks.push(block)
      }
    }
    transformed.push(changed ? { ...rawMessage, content: newBlocks } : rawMessage)
  }
  return transformed
}

/**
 * Apply every request-side transformation.
 * @param config - patcher configuration.
 * @param body - parsed request JSON object.
 * @returns transformed request object.
 */
export function transformRequest(config: PatcherConfig, body: JsonObject): JsonObject {
  const result: JsonObject = { ...body }
  const rules = config.rules
  const allowlist = config.toolPolicy === 'allowlist'
  const toolSearch = config.toolPolicy === 'tool_search'
  const curate = allowlist || toolSearch
  const toolRules = curate
    ? [...effectiveToolNameRules(config), ...rules.filter(rule => rule.category !== 'tool_name')]
    : rules
  const [requestMap] = buildToolNameMaps(toolRules)
  const serverNames = config.mcpServerNames.map(sanitizeMcpServerName)

  const toolsValue = result.tools
  let keptNames: Set<string> | undefined
  let availableWireToolNames: Set<string> | undefined
  let deferredMcpNames: string[] = []
  if (Array.isArray(toolsValue)) {
    let declared = toolsValue.filter(isRecord)
    if (curate) {
      declared = curtailTools(declared, {
        mcpAllow: config.mcpAllow,
        maxTools: config.maxTools,
        nativeAllow: config.nativeAllow,
        deny: config.deny,
        toolSearch,
        serverNames,
      })
      keptNames = new Set(declared.flatMap((tool) => {
        const name = stringValue(tool.name)
        return name === undefined ? [] : [name]
      }))
    }
    if (toolSearch) {
      const originalNames = declared.flatMap((tool) => {
        const name = stringValue(tool.name)
        return name === undefined ? [] : [name]
      })
      const [mcpRequestMap] = buildMcpWireMaps(originalNames, serverNames)
      Object.assign(requestMap, mcpRequestMap)
    }
    const transformedTools = transformTools(declared, toolRules, { toolSearch, serverNames })
    result.tools = transformedTools
    availableWireToolNames = new Set(transformedTools.flatMap((tool) => {
      const name = stringValue(tool.name)
      return name === undefined ? [] : [name]
    }))
    if (toolSearch) {
      deferredMcpNames = transformedTools.flatMap((tool) => {
        const name = stringValue(tool.name)
        return tool.defer_loading === true && name !== undefined ? [name] : []
      })
    }
  }

  const system = result.system
  if (Array.isArray(system)) {
    result.system = transformSystemBlocks(system.filter(isRecord), rulesByCategory(rules, 'system'), {
      attributionTemplate: config.attributionTemplate,
      claudeCodeVersion: config.claudeCodeVersion,
      identityText: config.identityText,
      deferredMcpNames,
    })
  } else if (typeof system === 'string') {
    result.system = transformSystemBlocks([{ type: 'text', text: system }], rulesByCategory(rules, 'system'), {
      attributionTemplate: config.attributionTemplate,
      claudeCodeVersion: config.claudeCodeVersion,
      identityText: config.identityText,
      deferredMcpNames,
    })
  }

  const messages = result.messages
  if (Array.isArray(messages) && (curate || Object.keys(requestMap).length > 0)) {
    result.messages = transformMessages(messages, requestMap, {
      toolSearch,
      serverNames,
      ...availableWireToolNames === undefined ? {} : { availableWireToolNames },
    })
  }

  if (curate && Object.hasOwn(result, 'tool_choice')) {
    const curtailed = curtailToolChoice(result.tool_choice, requestMap, keptNames, { toolSearch, serverNames })
    if (curtailed === undefined) delete result.tool_choice
    else result.tool_choice = curtailed
  }
  return result
}

/**
 * Build upstream headers from scratch, keeping only essentials and applying header rules.
 * @param config - patcher configuration.
 * @param incoming - inbound request headers.
 * @param sessionId - per-proxy session id.
 * @param resolveRotatedAuthorization - optional rotation resolver for stale bearer tokens.
 * @returns upstream headers.
 */
export function buildUpstreamHeaders(
  config: PatcherConfig,
  incoming: Readonly<Record<string, string | string[] | undefined>>,
  sessionId: string,
  resolveRotatedAuthorization?: (header: string) => string,
): Record<string, string> {
  const normalized: Record<string, string> = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (typeof value === 'string') normalized[name.toLowerCase()] = value
    else if (Array.isArray(value)) normalized[name.toLowerCase()] = value.join(', ')
  }
  const headers: Record<string, string> = {}
  const authorization = normalized.authorization
  if (authorization !== undefined) {
    headers.authorization = resolveRotatedAuthorization === undefined
      ? authorization
      : resolveRotatedAuthorization(authorization)
  }
  const version = normalized['anthropic-version']
  if (version !== undefined) headers['anthropic-version'] = version
  headers['content-type'] = 'application/json'
  for (const rule of rulesByCategory(config.rules, 'header')) {
    const value = renderTemplate(rule.replace, { version: config.claudeCodeVersion, sessionId })
    const name = rule.find.toLowerCase()
    if (value === '') Reflect.deleteProperty(headers, name)
    else headers[name] = value
  }
  if (config.addSessionId) headers['x-claude-code-session-id'] = sessionId
  return headers
}

function reverseToolSearchResultBlock(
  block: JsonObject,
  responseMap: Readonly<Record<string, string>>,
  options: { toolSearch: boolean; legacyMcpFallback?: boolean },
): JsonObject {
  const inner = block.content
  if (!isRecord(inner)) return block
  const refs = inner.tool_references
  if (!Array.isArray(refs)) return block
  const newRefs: unknown[] = []
  let changed = false
  for (const rawRef of refs) {
    if (!isRecord(rawRef)) {
      newRefs.push(rawRef)
      continue
    }
    let ref = rawRef
    const rname = stringValue(ref.tool_name)
    if (rname !== undefined) {
      const mapped = resolveResponseToolName(rname, responseMap, options)
      if (mapped !== rname) {
        ref = { ...ref, tool_name: mapped }
        changed = true
      }
    }
    newRefs.push(ref)
  }
  return changed ? { ...block, content: { ...inner, tool_references: newRefs } } : block
}

function reverseContent(
  content: readonly JsonObject[],
  responseMap: Readonly<Record<string, string>>,
  textRules: readonly PatcherRule[],
  toolInputRules: readonly PatcherRule[],
  options: { toolSearch: boolean; legacyMcpFallback?: boolean },
): JsonObject[] {
  const patched: JsonObject[] = []
  for (const rawBlock of content) {
    const block = rawBlock
    if (block.type === 'tool_use') {
      const newBlock: JsonObject = { ...block }
      const name = stringValue(newBlock.name)
      if (name !== undefined) {
        const mapped = resolveResponseToolName(name, responseMap, options)
        if (mapped !== name) newBlock.name = mapped
      }
      const toolInput = newBlock.input
      if (isRecord(toolInput) && toolInputRules.length > 0) {
        const inputStr = JSON.stringify(toolInput)
        const reversed = applyRules(inputStr, toolInputRules)
        if (reversed !== inputStr) {
          let parsed: unknown
          try { parsed = JSON.parse(reversed) } catch (_invalidReversedJson) {
            // Keep the original tool input when a reverse rule makes it invalid JSON.
          }
          if (isRecord(parsed)) newBlock.input = parsed
        }
      }
      patched.push(newBlock)
    } else if (block.type === 'tool_search_tool_result') {
      patched.push(reverseToolSearchResultBlock(block, responseMap, options))
    } else if (block.type === 'text') {
      const text = stringValue(block.text)
      if (text !== undefined) {
        const reversed = applyRules(text, textRules)
        patched.push(reversed === text ? block : { ...block, text: reversed })
      } else {
        patched.push(block)
      }
    } else {
      patched.push(block)
    }
  }
  return patched
}

/**
 * Reverse-patch one SSE event object.
 * @param event - decoded SSE event.
 * @param responseMap - wire-to-original tool-name map.
 * @param textRules - response text rules.
 * @param toolInputRules - response tool-input rules.
 * @param options - policy and optional legacy MCP fallback.
 * @returns patched event.
 */
export function reverseSseEvent(
  event: JsonObject,
  responseMap: Readonly<Record<string, string>>,
  textRules: readonly PatcherRule[],
  toolInputRules: readonly PatcherRule[],
  options: { toolSearch?: boolean; legacyMcpFallback?: boolean } = {},
): JsonObject {
  const opts = { toolSearch: options.toolSearch === true, legacyMcpFallback: options.legacyMcpFallback === true }
  const eventType = stringValue(event.type)
  if (eventType === 'content_block_start') {
    const block = event.content_block
    if (isRecord(block)) {
      if (block.type === 'tool_use') {
        const name = stringValue(block.name)
        if (name !== undefined) {
          const mapped = resolveResponseToolName(name, responseMap, opts)
          if (mapped !== name) return { ...event, content_block: { ...block, name: mapped } }
        }
      } else if (block.type === 'tool_search_tool_result') {
        const patched = reverseToolSearchResultBlock(block, responseMap, opts)
        if (patched !== block) return { ...event, content_block: patched }
      }
    }
  } else if (eventType === 'content_block_delta') {
    const delta = event.delta
    if (isRecord(delta) && delta.type === 'text_delta') {
      const text = stringValue(delta.text)
      if (text !== undefined) {
        const reversed = applyRules(text, textRules)
        if (reversed !== text) return { ...event, delta: { ...delta, text: reversed } }
      }
    }
  } else if (eventType === 'message_start') {
    const message = event.message
    if (isRecord(message) && Array.isArray(message.content)) {
      return {
        ...event,
        message: {
          ...message,
          content: reverseContent(message.content.filter(isRecord), responseMap, textRules, toolInputRules, opts),
        },
      }
    }
  }
  return event
}

/**
 * Reverse-patch a complete non-streaming Messages response.
 * @param response - decoded response object.
 * @param responseMap - wire-to-original tool-name map.
 * @param textRules - response text rules.
 * @param toolInputRules - response tool-input rules.
 * @param options - policy and optional legacy MCP fallback.
 * @returns patched response.
 */
export function reverseFullResponse(
  response: JsonObject,
  responseMap: Readonly<Record<string, string>>,
  textRules: readonly PatcherRule[],
  toolInputRules: readonly PatcherRule[],
  options: { toolSearch?: boolean; legacyMcpFallback?: boolean } = {},
): JsonObject {
  const content = response.content
  if (!Array.isArray(content)) return response
  return {
    ...response,
    content: reverseContent(content.filter(isRecord), responseMap, textRules, toolInputRules, {
      toolSearch: options.toolSearch === true,
      legacyMcpFallback: options.legacyMcpFallback === true,
    }),
  }
}

function hasDeferredTools(body: JsonObject): boolean {
  const tools = body.tools
  return Array.isArray(tools) && tools.some(tool => isRecord(tool) && tool.defer_loading === true)
}

/**
 * Strip deferred tool-search shape for endpoints that reject it.
 * @param body - transformed request body.
 * @returns eager request body.
 */
export function stripDeferredToolSearchShape(body: JsonObject): JsonObject {
  const patched: JsonObject = { ...body }
  if (Array.isArray(patched.tools)) {
    const eagerTools: JsonObject[] = []
    for (const rawTool of patched.tools) {
      if (!isRecord(rawTool)) continue
      if (rawTool.name === TOOL_SEARCH_BM25_TOOL_NAME) continue
      const tool: JsonObject = { ...rawTool }
      delete tool.defer_loading
      eagerTools.push(tool)
    }
    patched.tools = eagerTools
  }
  if (Array.isArray(patched.messages)) {
    const cleanMessages: unknown[] = []
    for (const rawMsg of patched.messages) {
      if (!isRecord(rawMsg) || !Array.isArray(rawMsg.content)) {
        cleanMessages.push(rawMsg)
        continue
      }
      const filtered = rawMsg.content.filter(block => !(isRecord(block)
        && (block.type === 'server_tool_use' || block.type === 'tool_search_tool_result')))
      cleanMessages.push({ ...rawMsg, content: filtered.length > 0 ? filtered : [{ type: 'text', text: '' }] })
    }
    patched.messages = cleanMessages
  }
  return patched
}

/**
 * Whether a 400/422 response rejects deferred tool-search fields.
 * @param status - upstream HTTP status.
 * @param rawBody - upstream response bytes.
 * @returns true for a defer-loading refusal.
 */
export function isDeferLoadingRefusal(status: number, rawBody: Uint8Array): boolean {
  if (status !== 400 && status !== 422) return false
  const text = new TextDecoder().decode(rawBody)
  return /\bdefer_loading\b|tool_search_tool/u.test(text)
}

function targetHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname || 'upstream'
  } catch (_invalidTargetUrl) {
    return 'upstream'
  }
}

type Dispatcher = Awaited<ReturnType<typeof createRouteDispatcher>>
type FetchInit = RequestInit & { dispatcher?: Dispatcher }

function explicitProxyLookup(proxy: string | undefined): { get(name: string): { value: string } | undefined } {
  return {
    get(name: string) {
      if (proxy === undefined) return undefined
      const lower = name.toLowerCase()
      if (lower === 'http_proxy' || lower === 'https_proxy') return { value: proxy }
      return undefined
    },
  }
}

/** Local loopback HTTP proxy implementing the OAuth patcher. */
export class AnthropicPatcherProxy {
  private config: PatcherConfig
  private readonly sessionId = randomUUID()
  private readonly resolveAuthorization: ((header: string) => string) | undefined
  private server: Server | undefined
  private boundPort = 0
  private running = false
  private starting: Promise<number> | undefined
  private dispatcher: Dispatcher | undefined
  private dispatcherProxy: string | undefined

  /**
   * @param config - patcher configuration.
   * @param options - optional authorization rotation resolver.
   */
  constructor(config: PatcherConfig, options: { resolveAuthorization?: (header: string) => string } = {}) {
    this.config = config
    this.resolveAuthorization = options.resolveAuthorization
  }

  /** Bound port once running, or zero. */
  get port(): number {
    return this.boundPort
  }

  /** Whether the listener is running. */
  get isRunning(): boolean {
    return this.running
  }

  /**
   * Replace the configuration used by subsequent requests.
   * @param config - new configuration.
   */
  reloadConfig(config: PatcherConfig): void {
    this.config = config
  }

  /**
   * Start listening on loopback.
   * @param port - optional port override; zero selects a free port.
   * @returns bound port.
   */
  start(port?: number): Promise<number> {
    if (this.running) return Promise.resolve(this.boundPort)
    this.starting ??= this.startOnce(port).finally(() => { this.starting = undefined })
    return this.starting
  }

  private async startOnce(port?: number): Promise<number> {
    if (this.running) return this.boundPort
    const listenPort = port ?? this.config.port
    const server = createServer((request, response) => {
      void this.handleRequest(request, response)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'EADDRINUSE') {
          reject(new PatcherError(
            `Anthropic patcher cannot bind 127.0.0.1:${String(listenPort)} — the port is already in use. `
            + 'Stop the other process using it, or set a different patcher port.',
            'PATCHER_BIND',
            { cause: error },
          ))
        } else {
          reject(new PatcherError(`Anthropic patcher failed to listen on 127.0.0.1:${String(listenPort)}`, 'PATCHER_BIND', { cause: error }))
        }
      })
      server.listen(listenPort, '127.0.0.1', () => { resolve() })
    })
    const address = server.address()
    this.boundPort = typeof address === 'object' && address !== null ? address.port : listenPort
    this.server = server
    this.running = true
    return this.boundPort
  }

  /** Stop listening and release the proxy transport. */
  async stop(): Promise<void> {
    this.running = false
    const server = this.server
    this.server = undefined
    if (server !== undefined) {
      await new Promise<void>((resolve) => {
        server.close(() => { resolve() })
        server.closeAllConnections()
      })
    }
    const dispatcher = this.dispatcher
    this.dispatcher = undefined
    this.dispatcherProxy = undefined
    if (dispatcher !== undefined) await dispatcher.close()
    this.boundPort = 0
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (request.method === 'GET' && request.url === '/health') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ status: 'ok', rules: this.config.rules.length }))
        return
      }
      if (request.method !== 'POST') {
        response.writeHead(405, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'Method not allowed' } }))
        return
      }
      await this.proxyRequest(request, response)
    } catch (error) {
      const host = targetHost(this.config.targetBaseUrl)
      const [type, message] = describeUpstreamError(error, host)
      if (!response.headersSent) {
        response.writeHead(502, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ type: 'error', error: { type, message } }))
      } else if (!response.writableEnded) {
        response.end()
      }
    }
  }

  private async proxyRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request)
    let raw: unknown
    try {
      raw = JSON.parse(body)
    } catch (_invalidJsonBody) {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'Invalid JSON body' } }))
      return
    }
    if (!isRecord(raw)) {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'Invalid JSON body' } }))
      return
    }
    const transformed = transformRequest(this.config, raw)
    const headers = buildUpstreamHeaders(this.config, request.headers, this.sessionId, this.resolveAuthorization)
    const pathAndQuery = request.url ?? '/'
    const targetUrl = `${this.config.targetBaseUrl.replace(/\/+$/u, '')}${pathAndQuery}`
    let upstream = await this.openUpstream(targetUrl, headers, JSON.stringify(transformed))

    if ((upstream.status === 400 || upstream.status === 422) && hasDeferredTools(transformed)) {
      const errorBytes = new Uint8Array(await upstream.arrayBuffer())
      if (isDeferLoadingRefusal(upstream.status, errorBytes)) {
        const fallbackBody = JSON.stringify(stripDeferredToolSearchShape(transformed))
        upstream = await this.openUpstream(targetUrl, headers, fallbackBody)
      } else {
        response.writeHead(upstream.status, filterHeaders(upstream.headers))
        response.end(errorBytes)
        return
      }
    }

    const contentType = upstream.headers.get('content-type') ?? ''
    const isStreaming = transformed.stream !== false && contentType.includes('text/event-stream')
    const [responseMap] = this.responseMaps(raw)
    if (isStreaming) {
      await this.streamResponse(response, upstream, responseMap)
    } else {
      await this.jsonResponse(response, upstream, responseMap)
    }
  }

  private responseMaps(original: JsonObject): readonly [Record<string, string>, Record<string, string>] {
    const nameRules = effectiveToolNameRules(this.config)
    const [, responseMap] = buildToolNameMaps(nameRules)
    const originalTools = Array.isArray(original.tools) ? original.tools.filter(isRecord) : []
    const requestMap = new Map<string, string>()
    const toolRules = this.config.toolPolicy === 'allowlist' || this.config.toolPolicy === 'tool_search'
      ? [...effectiveToolNameRules(this.config), ...this.config.rules.filter(rule => rule.category !== 'tool_name')]
      : this.config.rules
    const [effectiveRequestMap] = buildToolNameMaps(toolRules)
    for (const tool of originalTools) {
      const name = stringValue(tool.name)
      if (name !== undefined && effectiveRequestMap[name] !== undefined) {
        requestMap.set(effectiveRequestMap[name], name)
      }
    }
    const finalResponseMap: Record<string, string> = { ...responseMap, ...Object.fromEntries(requestMap) }
    if (this.config.toolPolicy === 'tool_search') {
      const serverNames = this.config.mcpServerNames.map(sanitizeMcpServerName)
      const originalNames = originalTools.flatMap((tool) => {
        const name = stringValue(tool.name)
        return name === undefined ? [] : [name]
      })
      const [, mcpResponseMap] = buildMcpWireMaps(originalNames, serverNames)
      Object.assign(finalResponseMap, mcpResponseMap)
    }
    return [finalResponseMap, responseMap]
  }

  private async openUpstream(targetUrl: string, headers: Record<string, string>, body: string): Promise<Response> {
    const dispatcher = await this.dispatcherForConfig()
    const controller = new AbortController()
    const timeout = setTimeout(() => { controller.abort(new PatcherError('Upstream response headers timed out', 'PATCHER_TIMEOUT')) }, UPSTREAM_HEADERS_TIMEOUT_MS)
    try {
      let lastError: unknown
      for (let attempt = 0; attempt <= UPSTREAM_CONNECT_MAX_RETRIES; attempt += 1) {
        try {
          const init: FetchInit = {
            method: 'POST',
            headers,
            body,
            signal: controller.signal,
            ...dispatcher === undefined ? {} : { dispatcher },
          }
          return await fetch(targetUrl, init)
        } catch (error) {
          lastError = error
          if (attempt < UPSTREAM_CONNECT_MAX_RETRIES && isRetryableConnectError(error)) continue
          throw error
        }
      }
      throw lastError
    } finally {
      clearTimeout(timeout)
    }
  }

  private async dispatcherForConfig(): Promise<Dispatcher | undefined> {
    const proxy = this.config.proxy
    if (proxy === undefined || proxy.length === 0) return undefined
    if (this.dispatcher !== undefined && this.dispatcherProxy === proxy) return this.dispatcher
    if (this.dispatcher !== undefined) {
      await this.dispatcher.close()
      this.dispatcher = undefined
    }
    this.dispatcher = await createRouteDispatcher(explicitProxyLookup(proxy))
    this.dispatcherProxy = proxy
    return this.dispatcher
  }

  private async streamResponse(response: ServerResponse, upstream: Response, responseMap: Record<string, string>): Promise<void> {
    response.writeHead(upstream.status, filterHeaders(upstream.headers))
    const textRules = responseTextRules(this.config.rules)
    const toolInputRules = responseToolInputRules(this.config.rules)
    const toolSearch = this.config.toolPolicy === 'tool_search'
    const reverseEvent = (event: Record<string, unknown>): Record<string, unknown> =>
      reverseSseEvent(event, responseMap, textRules, toolInputRules, { toolSearch })
    let pending: string[] = []
    const reframer = createAnthropicSseReframer((chunk) => { pending.push(chunk) }, {
      reverseEvent,
      reverseToolInput: value => applyRules(value, toolInputRules),
    })
    const body = upstream.body
    if (body !== null) {
      const reader = body.getReader()
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          reframer.onData(value)
          if (pending.length > 0) {
            response.write(pending.join(''))
            pending = []
          }
        }
      } finally {
        reader.releaseLock()
      }
    }
    reframer.onEnd()
    if (pending.length > 0) response.write(pending.join(''))
    response.end()
  }

  private async jsonResponse(response: ServerResponse, upstream: Response, responseMap: Record<string, string>): Promise<void> {
    const raw = new Uint8Array(await upstream.arrayBuffer())
    let responseBody = raw
    let parsed: unknown
    try { parsed = JSON.parse(new TextDecoder().decode(raw)) } catch (_invalidResponseJson) {
      // Non-JSON responses are forwarded unchanged.
    }
    if (isRecord(parsed)) {
      const textRules = responseTextRules(this.config.rules)
      const toolInputRules = responseToolInputRules(this.config.rules)
      const patched = reverseFullResponse(parsed, responseMap, textRules, toolInputRules, {
        toolSearch: this.config.toolPolicy === 'tool_search',
      })
      responseBody = new TextEncoder().encode(JSON.stringify(patched))
    }
    response.writeHead(upstream.status, filterHeaders(upstream.headers))
    response.end(responseBody)
  }
}

function filterHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, key) => {
    if (!DROPPED_UPSTREAM_HEADERS.has(key.toLowerCase())) result[key] = value
  })
  return result
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.once('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    request.once('error', reject)
  })
}
