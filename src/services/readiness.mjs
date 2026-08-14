const READY_LINE_PATTERN = /\bdsh\s+web:\s+(https?:\/\/[^\s)]+)/i

export function parseReadyUrl(line) {
  if (typeof line !== 'string') return undefined
  return READY_LINE_PATTERN.exec(line)?.[1]
}

export function createLineAccumulator(onLine) {
  let pending = ''

  const emitCompleteLines = () => {
    const lines = pending.split(/\r?\n/)
    pending = lines.pop() ?? ''
    for (const line of lines) onLine(line)
  }

  return {
    write(chunk) {
      pending += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      emitCompleteLines()
    },
    end() {
      if (pending.length > 0) onLine(pending)
      pending = ''
    },
  }
}

export function looksLikeDshHtml(html) {
  if (typeof html !== 'string') return false
  return html.includes('__DSH_BOOT__')
    || /<title>\s*DeepSeek Harness\s*<\/title>/i.test(html)
    || /@deepseek-ai\/dsh/i.test(html)
}

const delay = (milliseconds, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(signal.reason ?? new Error('Aborted'))
    return
  }
  const timer = setTimeout(resolve, milliseconds)
  timer.unref?.()
  signal?.addEventListener('abort', () => {
    clearTimeout(timer)
    reject(signal.reason ?? new Error('Aborted'))
  }, { once: true })
})

export async function waitForHttpReady(url, options = {}) {
  const {
    signal,
    timeoutMs = 60_000,
    intervalMs = 300,
    requestTimeoutMs = 1_500,
    fetchImpl = globalThis.fetch,
  } = options
  const deadline = Date.now() + timeoutMs
  let lastError

  while (Date.now() < deadline) {
    if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
    try {
      const requestSignal = signal === undefined
        ? AbortSignal.timeout(requestTimeoutMs)
        : AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)])
      const response = await fetchImpl(url, {
        cache: 'no-store',
        redirect: 'error',
        signal: requestSignal,
      })
      if (response.ok && looksLikeDshHtml(await response.text())) return url
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error
      lastError = error
    }
    await delay(intervalMs, signal)
  }

  const timeout = new Error(`Timed out waiting for ${url}`)
  timeout.code = 'DSH_STARTUP_TIMEOUT'
  timeout.cause = lastError
  throw timeout
}
