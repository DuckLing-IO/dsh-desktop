function textFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text.trim())
    .filter(Boolean)
    .join('\n')
}

export function createPreview(text, limit = 160) {
  const compact = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (compact.length <= limit) return compact
  return `${compact.slice(0, Math.max(1, limit - 1)).trimEnd()}…`
}

export function shouldSendNotification({ enabled, supported }) {
  return Boolean(enabled && supported)
}

export class DshNotificationAdapter {
  constructor(onNotification) {
    this.onNotification = onNotification
    this.baselines = new Map()
    this.titles = new Map()
    this.messages = new Map()
    this.seen = new Set()
  }

  acceptPayloadData(payloadData) {
    try {
      const envelope = JSON.parse(payloadData)
      return this.acceptFrame(envelope?.payload)
    } catch {
      return false
    }
  }

  acceptFrame(frame) {
    if (!frame || typeof frame !== 'object' || typeof frame.type !== 'string') return false
    const sessionId = frame.sessionId
    if (typeof sessionId !== 'string') return false

    if (frame.type === 'session/subscribed') {
      if (Number.isInteger(frame.lastSeq)) this.baselines.set(sessionId, frame.lastSeq)
      return false
    }
    if (frame.type === 'approval/requested') {
      return this.#emitOnce(`approval:${frame.approvalId}`, {
        kind: 'attention', sessionId, title: this.#title(sessionId), body: `等待批准：${frame.toolName || '工具操作'}`,
      })
    }
    if (frame.type === 'question/requested') {
      const first = frame.questions?.[0]
      return this.#emitOnce(`question:${sessionId}:${first?.id ?? JSON.stringify(frame.questions)}`, {
        kind: 'attention', sessionId, title: this.#title(sessionId), body: createPreview(first?.question || 'DeepSeek Harness 正在等待你的回答'),
      })
    }
    if (frame.type !== 'session/event' || !frame.event) return false

    const event = frame.event
    if (!Number.isInteger(event.seq)) return false
    const baseline = this.baselines.get(sessionId)
    if (baseline === undefined) {
      // WebSocket downlinks contain live events only. If the debugger attached
      // after the subscription baseline frame, process this first observed
      // event instead of silently losing a possible assistant completion.
      this.baselines.set(sessionId, event.seq - 1)
    }
    if (event.seq <= (this.baselines.get(sessionId) ?? -1)) return false
    this.baselines.set(sessionId, event.seq)

    if (event.type === 'session/title' && typeof event.data?.title === 'string') {
      this.titles.set(sessionId, event.data.title)
      return false
    }
    if (event.type === 'assistant/message') {
      const turn = event.data?.turn
      const text = textFromBlocks(event.data?.message?.content)
      if (Number.isInteger(turn) && text) this.messages.set(`${sessionId}:${turn}`, text)
      return false
    }
    if (event.type === 'turn/end') {
      const turn = event.data?.turn
      const key = `${sessionId}:${turn}`
      const text = this.messages.get(key)
      this.messages.delete(key)
      if (!text || event.data?.reason?.kind === 'cancelled') return false
      return this.#emitOnce(`turn:${sessionId}:${event.seq}`, {
        kind: 'turn-complete', sessionId, title: this.#title(sessionId), body: createPreview(text),
      })
    }
    return false
  }

  #title(sessionId) {
    const title = this.titles.get(sessionId)
    return title ? `DeepSeek Harness · ${title}` : 'DeepSeek Harness'
  }

  #emitOnce(key, payload) {
    if (this.seen.has(key)) return false
    this.seen.add(key)
    if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value)
    this.onNotification(payload)
    return true
  }
}
