import { EventEmitter } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { checkPortAvailable, findWindowsPortOwner, waitForPortRelease } from './port-check.mjs'
import { createLineAccumulator, parseReadyUrl, waitForHttpReady } from './readiness.mjs'

const execFileAsync = promisify(execFile)
const ANSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]/g

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export class PortInUseError extends Error {
  constructor(host, port, owner) {
    super(`${host}:${port} is already in use`)
    this.name = 'PortInUseError'
    this.code = 'PORT_IN_USE'
    this.host = host
    this.port = port
    this.owner = owner
  }
}

export class DshService extends EventEmitter {
  constructor(options) {
    super()
    this.rootDir = options.rootDir
    this.runtime = options.runtime
    this.logDir = options.logDir
    this.spawnProcess = options.spawnProcess ?? spawn
    this.host = options.host ?? '127.0.0.1'
    this.port = options.port ?? 3080
    this.startupTimeoutMs = options.startupTimeoutMs ?? 60_000
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 6_500
    this.httpProbeIntervalMs = options.httpProbeIntervalMs ?? 300
    this.checkPort = options.checkPort ?? checkPortAvailable
    this.findPortOwner = options.findPortOwner ?? findWindowsPortOwner
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.killTree = options.killTree ?? this.#killTree.bind(this)
    this.child = undefined
    this.childPid = undefined
    this.exitDeferred = undefined
    this.readyDeferred = undefined
    this.abortController = undefined
    this.logStream = undefined
    this.logLines = []
    this.state = { phase: 'idle' }
    this.startPromise = undefined
    this.stopPromise = undefined
  }

  get url() {
    return `http://${this.host}:${this.port}`
  }

  snapshot() {
    return {
      ...this.state,
      pid: this.childPid,
      url: this.url,
      logs: [...this.logLines],
    }
  }

  #transition(phase, detail = {}) {
    this.state = { phase, ...detail }
    this.emit('state', this.snapshot())
  }

  #record(source, value) {
    const clean = String(value).replace(ANSI_PATTERN, '').trimEnd()
    if (clean.length === 0) return
    const lines = clean.split(/\r?\n/)
    for (const line of lines) {
      const entry = `[${new Date().toISOString()}] [${source}] ${line}`
      this.logLines.push(entry)
      if (this.logLines.length > 120) this.logLines.shift()
      this.logStream?.write(`${entry}\n`)
      this.emit('log', entry)
    }
  }

  async #openLog() {
    await mkdir(this.logDir, { recursive: true })
    const filename = path.join(this.logDir, 'dsh-service.log')
    // A fresh UTF-8 BOM-marked file avoids stale OEM-code-page output from an
    // earlier launch being interpreted as the encoding of the current log.
    this.logStream = createWriteStream(filename, { flags: 'w', encoding: 'utf8' })
    this.logStream.write(`\uFEFF===== desktop launch ${new Date().toISOString()} =====\n`)
  }

  async start() {
    if (this.state.phase === 'ready') return this.snapshot()
    if (this.startPromise !== undefined) return await this.startPromise
    this.startPromise = this.#startInternal()
    try {
      return await this.startPromise
    } finally {
      this.startPromise = undefined
    }
  }

  async #startInternal() {
    await this.#openLog()
    this.#transition('checking', { message: `正在检查 ${this.host}:${this.port}` })
    const available = await this.checkPort(this.host, this.port)
    if (!available) {
      const owner = await this.findPortOwner(this.port)
      const error = new PortInUseError(this.host, this.port, owner)
      this.#transition('error', { code: error.code, message: error.message, owner })
      this.logStream?.end()
      this.logStream = undefined
      throw error
    }

    this.#transition('starting', { message: '正在启动 DeepSeek Harness 后台服务' })
    this.abortController = new AbortController()
    this.exitDeferred = deferred()
    this.readyDeferred = deferred()

    try {
      const packageLaunch = this.runtime?.launchMode === 'package' || Boolean(this.runtime?.binPath)
      if (!this.runtime?.nodePath || (packageLaunch ? !this.runtime.binPath : !this.runtime.commandPath)) {
        const error = new Error('Validated external DeepSeek Harness runtime is required')
        error.code = 'DSH_RUNTIME_INVALID'
        throw error
      }
      const executable = packageLaunch ? this.runtime.nodePath : this.runtime.commandPath
      const prefixArgs = packageLaunch
        ? ['--expose-internals', this.runtime.binPath]
        : this.runtime.commandArgs
      this.child = this.spawnProcess(executable, [
        ...prefixArgs,
        'web',
        '--host', this.host,
        '--port', String(this.port),
      ], {
        cwd: this.rootDir,
        env: {
          ...process.env,
          LANG: 'zh_CN.UTF-8',
          LC_ALL: 'zh_CN.UTF-8',
          PYTHONUTF8: '1',
          FORCE_COLOR: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: this.runtime.useShell === true,
        windowsHide: true,
      })
    } catch (error) {
      this.#record('desktop', error.stack ?? error.message ?? error)
      this.#transition('error', { code: 'DSH_SPAWN_FAILED', message: '无法创建 DeepSeek Harness 后台进程' })
      throw error
    }

    const child = this.child
    let readinessCandidate
    const confirmReady = readyUrl => {
      if (readinessCandidate !== undefined) return
      readinessCandidate = readyUrl
      setTimeout(() => {
        if (this.child === child && !this.abortController.signal.aborted) {
          this.readyDeferred?.resolve(readyUrl)
        }
      }, 300)
    }
    child.once('spawn', () => {
      this.childPid = child.pid
      this.#record('desktop', `DeepSeek Harness process spawned with PID ${this.childPid ?? 'unknown'}`)
      this.#transition('waiting', { message: '正在等待 WebUI 就绪' })
    })

    const stdoutLines = createLineAccumulator(line => {
      this.#record('stdout', line)
      const readyUrl = parseReadyUrl(line)
      if (readyUrl !== undefined) {
        this.#transition('connecting', { message: 'Web 服务已就绪，正在连接界面', readyUrl })
        confirmReady(readyUrl)
      }
    })
    child.stdout?.on('data', chunk => stdoutLines.write(chunk))
    child.stdout?.once('end', () => stdoutLines.end())
    child.stderr?.on('data', chunk => this.#record('stderr', chunk))

    child.once('error', error => {
      this.#record('utility', error.report ?? error.message ?? error)
      if (this.readyDeferred !== undefined) this.readyDeferred.reject(error)
    })
    child.once('exit', code => {
      const pid = this.childPid
      this.#record('desktop', `DeepSeek Harness process ${pid ?? 'unknown'} exited with code ${code}`)
      this.childPid = undefined
      this.exitDeferred?.resolve(code)
      if (!['stopping', 'stopped'].includes(this.state.phase)) {
        const error = new Error(`DeepSeek Harness exited before the desktop shell stopped it (code ${code})`)
        error.code = 'DSH_EXITED'
        this.readyDeferred?.reject(error)
        if (this.state.phase === 'ready') {
          this.#transition('error', { code: error.code, message: 'DeepSeek Harness 后台服务意外退出', exitCode: code })
          this.emit('unexpected-exit', { code, pid })
        }
      }
      this.child = undefined
    })

    void waitForHttpReady(this.url, {
      signal: this.abortController.signal,
      timeoutMs: this.startupTimeoutMs,
      intervalMs: this.httpProbeIntervalMs,
      fetchImpl: this.fetchImpl,
    }).then(
      readyUrl => confirmReady(readyUrl),
      error => this.readyDeferred?.reject(error),
    )

    try {
      const readyUrl = await this.readyDeferred.promise
      if (this.abortController.signal.aborted) throw this.abortController.signal.reason
      this.#transition('ready', { message: 'DeepSeek Harness 已就绪', readyUrl })
      return this.snapshot()
    } catch (error) {
      if (!this.abortController.signal.aborted) {
        this.#record('desktop', error.stack ?? error.message ?? error)
        const code = error.code ?? 'DSH_START_FAILED'
        this.#transition('error', { code, message: code === 'DSH_STARTUP_TIMEOUT' ? 'DeepSeek Harness 启动超时' : 'DeepSeek Harness 启动失败' })
      }
      await this.stop()
      throw error
    }
  }

  async stop() {
    if (this.stopPromise !== undefined) return await this.stopPromise
    this.stopPromise = this.#stopInternal()
    try {
      return await this.stopPromise
    } finally {
      this.stopPromise = undefined
    }
  }

  async #stopInternal() {
    const child = this.child
    const ownedPid = this.childPid
    if (child === undefined) {
      this.abortController?.abort(new Error('Desktop service stopped'))
      this.#transition('stopped', { message: 'DeepSeek Harness 服务已停止' })
      this.logStream?.end()
      this.logStream = undefined
      return
    }

    this.#transition('stopping', { message: '正在安全结束 DeepSeek Harness 后台服务' })
    this.abortController?.abort(new Error('Desktop service stopped'))
    const packageLaunch = this.runtime?.launchMode === 'package' || Boolean(this.runtime?.binPath)
    const wrapperTreeNeedsTermination = process.platform === 'win32' && !packageLaunch && ownedPid !== undefined
    if (wrapperTreeNeedsTermination) {
      this.#record('desktop', `Terminating owned DeepSeek Harness wrapper tree ${ownedPid}`)
      await this.killTree(ownedPid)
    } else {
      try {
        child.kill('SIGTERM')
        this.#record('desktop', `SIGTERM requested for PID ${ownedPid ?? 'unknown'}`)
      } catch (error) {
        this.#record('desktop', `Could not send graceful shutdown message: ${error.message}`)
      }
    }

    const exited = await Promise.race([
      this.exitDeferred?.promise.then(() => true) ?? Promise.resolve(true),
      new Promise(resolve => setTimeout(() => resolve(false), this.shutdownTimeoutMs)),
    ])

    if (!exited && ownedPid !== undefined) {
      this.#record('desktop', `Grace period expired; terminating owned process tree ${ownedPid}`)
      await this.killTree(ownedPid)
      await Promise.race([
        this.exitDeferred?.promise,
        new Promise(resolve => setTimeout(resolve, 2_000)),
      ])
    }
    if (this.child !== undefined) this.child.kill()
    await waitForPortRelease(this.host, this.port, { timeoutMs: 3_000 })
    this.child = undefined
    this.childPid = undefined
    this.#transition('stopped', { message: 'DeepSeek Harness 服务已停止' })
    this.logStream?.end()
    this.logStream = undefined
  }

  async #killTree(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return
    try {
      if (process.platform === 'win32') {
        await execFileAsync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 5_000,
        })
      } else {
        process.kill(pid, 'SIGKILL')
      }
    } catch (error) {
      if (error.code !== 'ESRCH') this.#record('desktop', `Process-tree fallback reported: ${error.message}`)
    }
  }
}
