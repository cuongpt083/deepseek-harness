/** Claude family thinking-off wire modes and payload normalization. */

import { describe, expect, it } from 'vitest'
import type { PiAiRequestPayloadContext } from '@deepseek-ai/dsh-llm-pi-ai'
import { claudeThinkingOffMode, prepareClaudePayload } from '../src/claude-models.ts'

function request(model: string, reasoning?: 'off' | 'medium'): PiAiRequestPayloadContext {
  return {
    provider: 'anthropic-oauth',
    model,
    baseURL: 'https://api.anthropic.com',
    api: 'anthropic-messages',
    reasoning,
  }
}

describe('Claude thinking-off modes', () => {
  it('uses between_tools for Sonnet 5.5 and adaptive low for always-on families', () => {
    expect(claudeThinkingOffMode('claude-sonnet-5-5')).toBe('between_tools')
    expect(claudeThinkingOffMode('anthropic/claude-sonnet-5-5')).toBe('between_tools')
    expect(claudeThinkingOffMode('claude-sonnet-5-6')).toBe('between_tools')
    expect(claudeThinkingOffMode('claude-opus-5-5')).toBe('adaptive_low')
    expect(claudeThinkingOffMode('claude-fable-5-1')).toBe('adaptive_low')
    expect(claudeThinkingOffMode('claude-fable-5-2')).toBe('adaptive_low')
    expect(claudeThinkingOffMode('claude-mythos-5-1')).toBe('adaptive_low')
  })

  it('leaves older and other Claude models unchanged', () => {
    for (const model of [
      'claude-sonnet-5',
      'claude-opus-5',
      'claude-haiku-5-5',
      'claude-opus-4-8',
      'claude-sonnet-4-6',
      'claude-mythos-preview',
      'some-other-model',
    ]) expect(claudeThinkingOffMode(model)).toBeUndefined()
  })
})

describe('Claude payload preparation', () => {
  it('turns a disabled Sonnet 5.5 request into between_tools without temperature', () => {
    const next = prepareClaudePayload(
      request('claude-sonnet-5-5', 'off'),
      { thinking: { type: 'disabled' }, temperature: 0.7 },
    )
    expect(next).toEqual({ thinking: { type: 'between_tools' } })
    expect(prepareClaudePayload(request('claude-sonnet-5-5', 'off'), next!)).toEqual(next)
  })

  it('lifts an always-on model request to adaptive low', () => {
    const next = prepareClaudePayload(
      request('claude-opus-5-5'),
      { thinking: { type: 'disabled' }, temperature: 0.7 },
    )
    expect(next).toEqual({ thinking: { type: 'adaptive' }, output_config: { effort: 'low' } })
  })

  it('keeps active reasoning unchanged apart from removing temperature', () => {
    const input = { thinking: { type: 'enabled', budget_tokens: 4096 }, temperature: 0.7 }
    expect(prepareClaudePayload(request('claude-sonnet-5-5', 'medium'), input)).toEqual({
      thinking: { type: 'enabled', budget_tokens: 4096 },
    })
  })

  it('returns undefined for untouched models and non-Anthropic protocols', () => {
    const payload = { thinking: { type: 'disabled' } }
    expect(prepareClaudePayload(request('claude-sonnet-4-6'), payload)).toBeUndefined()
    expect(prepareClaudePayload({ ...request('claude-sonnet-5-5'), api: 'openai-completions' }, payload)).toBeUndefined()
  })
})
