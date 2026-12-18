/**
 * Anthropic Messages SSE stream re-framer. Buffers complete events, accumulates
 * `input_json_delta` fragments per content block, and re-emits well-formed
 * `event:`/`data:` frames after reverse-patching.
 * @module @deepseek-ai/dsh-llm-patcher/sse
 */

export type ReverseEvent = (event: Record<string, unknown>) => Record<string, unknown>
/** Transform accumulated tool-input JSON before re-emitting it. */
export type ReverseToolInput = (value: string) => string

/** Stateful SSE re-framer. Feed chunks with {@link onData} and finish with {@link onEnd}. */
export class SseReframer {
  private buffer = ''
  private currentEvent: string | undefined
  private currentData: string[] = []
  private readonly toolInputAccum = new Map<number, string>()

  /**
   * @param write - sink receiving complete SSE frames.
   * @param reverseEvent - patches one decoded event object.
   * @param reverseToolInput - patches accumulated tool-input JSON.
   * @param onReverseToolInput - optional observer invoked when a tool input changed.
   */
  constructor(
    private readonly write: (chunk: string) => void,
    private readonly reverseEvent: ReverseEvent,
    private readonly reverseToolInput: ReverseToolInput,
    private readonly onReverseToolInput?: (index: number) => void,
  ) {}

  /**
   * Consume one network chunk.
   * @param chunk - UTF-8 bytes or text.
   */
  onData(chunk: Uint8Array | string): void {
    this.buffer += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    let newline = this.buffer.indexOf('\n')
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      this.consumeLine(line)
      newline = this.buffer.indexOf('\n')
    }
  }

  /** Flush remaining input and any buffered event. */
  onEnd(): void {
    if (this.buffer.length > 0) {
      this.consumeLine(this.buffer)
      this.buffer = ''
    }
    this.flush()
  }

  private consumeLine(rawLine: string): void {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '') {
      this.flush()
    } else if (line.startsWith('event:')) {
      this.currentEvent = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      let value = line.slice(5)
      if (value.startsWith(' ')) value = value.slice(1)
      this.currentData.push(value)
    }
  }

  private flush(): void {
    if (this.currentData.length > 0) {
      this.handleEvent(this.currentEvent, this.currentData.join('\n'))
    }
    this.currentEvent = undefined
    this.currentData = []
  }

  private writeEvent(eventName: string, data: unknown): void {
    this.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  private handleEvent(eventName: string | undefined, dataStr: string): void {
    if (dataStr.trim() === '[DONE]') {
      this.write('data: [DONE]\n\n')
      return
    }
    let raw: unknown
    try {
      raw = JSON.parse(dataStr)
    } catch (_invalidJson) {
      const prefix = eventName === undefined ? '' : `event: ${eventName}\n`
      this.write(`${prefix}data: ${dataStr}\n\n`)
      return
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      const prefix = eventName === undefined ? '' : `event: ${eventName}\n`
      this.write(`${prefix}data: ${dataStr}\n\n`)
      return
    }
    const event = raw as Record<string, unknown>
    const eventType = typeof event.type === 'string' ? event.type : (eventName ?? '')
    const indexValue = event.index
    const index = typeof indexValue === 'number' && Number.isSafeInteger(indexValue) ? indexValue : undefined

    if (eventType === 'content_block_delta' && index !== undefined) {
      const delta = event.delta
      if (typeof delta === 'object' && delta !== null && !Array.isArray(delta)) {
        const deltaRecord = delta as Record<string, unknown>
        const partial = deltaRecord.partial_json
        if (deltaRecord.type === 'input_json_delta' && typeof partial === 'string') {
          this.toolInputAccum.set(index, (this.toolInputAccum.get(index) ?? '') + partial)
          return
        }
      }
    }

    if (eventType === 'content_block_stop' && index !== undefined) {
      const accumulated = this.toolInputAccum.get(index)
      if (accumulated !== undefined) {
        this.toolInputAccum.delete(index)
        const reversedJson = this.reverseToolInput(accumulated)
        if (reversedJson !== accumulated && this.onReverseToolInput !== undefined) {
          this.onReverseToolInput(index)
        }
        this.writeEvent('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: reversedJson },
        })
      }
    }

    const patched = this.reverseEvent(event)
    this.writeEvent(eventName === undefined || eventName === '' ? eventType : eventName, patched)
  }
}

/**
 * Create an SSE re-framer writing through a callback.
 * @param write - frame sink.
 * @param options - reverse callbacks.
 * @returns configured re-framer.
 */
export function createAnthropicSseReframer(
  write: (chunk: string) => void,
  options: {
    reverseEvent: ReverseEvent
    reverseToolInput: ReverseToolInput
    onReverseToolInput?: (index: number) => void
  },
): SseReframer {
  return new SseReframer(write, options.reverseEvent, options.reverseToolInput, options.onReverseToolInput)
}
