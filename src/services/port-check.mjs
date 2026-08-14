import net from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export async function checkPortAvailable(host, port) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new TypeError(`Invalid TCP port: ${port}`)
  }

  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') {
        resolve(false)
        return
      }
      reject(error)
    })
    server.listen({ host, port, exclusive: true }, () => {
      server.close(error => error === undefined ? resolve(true) : reject(error))
    })
  })
}

export async function findWindowsPortOwner(port) {
  if (process.platform !== 'win32' || !Number.isInteger(port)) return undefined
  const script = [
    `$connection = Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1`,
    'if ($null -eq $connection) { return }',
    '$process = Get-Process -Id $connection.OwningProcess -ErrorAction SilentlyContinue',
    '[pscustomobject]@{ pid = $connection.OwningProcess; processName = $process.ProcessName; path = $process.Path } | ConvertTo-Json -Compress',
  ].join('; ')
  try {
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script,
    ], { windowsHide: true, timeout: 4_000 })
    const value = stdout.trim()
    return value.length === 0 ? undefined : JSON.parse(value)
  } catch {
    return undefined
  }
}

export async function waitForPortRelease(host, port, options = {}) {
  const { timeoutMs = 3_000, intervalMs = 100 } = options
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await checkPortAvailable(host, port)) return true
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  return await checkPortAvailable(host, port)
}
