import { access, readFile, realpath, stat } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
export const MINIMUM_DSH_VERSION = '0.1.0-rc.6'

function parseVersion(value) {
  const match = String(value).trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
  if (!match) return undefined
  return { core: match.slice(1, 4).map(Number), pre: match[4]?.split('.') }
}

export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) throw new Error(`无法比较版本：${left} / ${right}`)
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] > b.core[index] ? 1 : -1
  }
  if (!a.pre && !b.pre) return 0
  if (!a.pre) return 1
  if (!b.pre) return -1
  const length = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < length; index += 1) {
    if (a.pre[index] === undefined) return -1
    if (b.pre[index] === undefined) return 1
    if (a.pre[index] === b.pre[index]) continue
    const an = /^\d+$/.test(a.pre[index]) ? Number(a.pre[index]) : undefined
    const bn = /^\d+$/.test(b.pre[index]) ? Number(b.pre[index]) : undefined
    if (an !== undefined && bn !== undefined) return an > bn ? 1 : -1
    if (an !== undefined) return -1
    if (bn !== undefined) return 1
    return a.pre[index].localeCompare(b.pre[index]) > 0 ? 1 : -1
  }
  return 0
}

async function isFile(filePath) {
  try {
    await access(filePath, fsConstants.R_OK)
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

async function isDirectory(directoryPath) {
  try {
    return (await stat(directoryPath)).isDirectory()
  } catch {
    return false
  }
}

async function resolveCommand(names, exec = execFileAsync) {
  const command = process.platform === 'win32' ? 'where.exe' : 'which'
  for (const name of names) {
    try {
      const { stdout } = await exec(command, [name], { windowsHide: true, timeout: 5_000 })
      const first = stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean)
      if (first) return await realpath(first).catch(() => first)
    } catch {
      // Try the next launcher name.
    }
  }
  return undefined
}

async function resolveNodePath(exec = execFileAsync) {
  return await resolveCommand(process.platform === 'win32' ? ['node.exe', 'node'] : ['node'], exec)
}

async function resolveWindowsCli(launcherPath, relativeCandidates) {
  if (!launcherPath) return undefined
  const launcherDirectory = path.dirname(launcherPath)
  for (const relativePath of relativeCandidates) {
    const candidate = path.resolve(launcherDirectory, relativePath)
    if (await isFile(candidate)) return candidate
  }
  return undefined
}

async function normalizePackageRoot(candidate) {
  if (!candidate) return undefined
  let resolved = path.resolve(candidate)
  if (path.basename(resolved).toLowerCase() === 'package.json') resolved = path.dirname(resolved)
  const candidateIsFile = await stat(resolved).then(value => value.isFile()).catch(() => false)
  if (candidateIsFile && ['dsh.cmd', 'dsh.exe', 'dsh'].includes(path.basename(resolved).toLowerCase())) {
    resolved = path.resolve(path.dirname(resolved), '..', 'node_modules', '@deepseek-ai', 'dsh')
  }
  const nested = path.join(resolved, 'node_modules', '@deepseek-ai', 'dsh')
  if (await isFile(path.join(nested, 'package.json'))) return nested
  return resolved
}

async function validatePackageCandidate(candidate, sourceKind, nodePath) {
  const packageRoot = await normalizePackageRoot(candidate)
  const manifestPath = packageRoot && path.join(packageRoot, 'package.json')
  if (!manifestPath || !(await isFile(manifestPath))) return undefined
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (manifest.name !== '@deepseek-ai/dsh') return undefined
    const declaredBin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.dsh
    const binPath = typeof declaredBin === 'string' ? path.resolve(packageRoot, declaredBin) : undefined
    if (!binPath || !(await isFile(binPath))) {
      return { status: 'invalid', launchMode: 'package', sourceKind, sourcePath: candidate, packageRoot, version: manifest.version, failure: 'DSH_EXECUTABLE_MISSING' }
    }
    if (!parseVersion(manifest.version)) {
      return { status: 'invalid', launchMode: 'package', sourceKind, sourcePath: candidate, packageRoot, binPath, version: manifest.version, failure: 'DSH_VERSION_INVALID' }
    }
    if (compareVersions(manifest.version, MINIMUM_DSH_VERSION) < 0) {
      return { status: 'outdated', launchMode: 'package', sourceKind, sourcePath: candidate, packageRoot, binPath, nodePath, version: manifest.version, failure: 'DSH_VERSION_TOO_OLD' }
    }
    if (!nodePath) {
      return { status: 'invalid', launchMode: 'package', sourceKind, sourcePath: candidate, packageRoot, binPath, version: manifest.version, failure: 'NODE_NOT_FOUND' }
    }
    return { status: 'ready', launchMode: 'package', sourceKind, sourcePath: candidate, packageRoot, binPath, nodePath, version: manifest.version }
  } catch (error) {
    return { status: 'invalid', launchMode: 'package', sourceKind, sourcePath: candidate, packageRoot, failure: 'DSH_MANIFEST_INVALID', detail: error.message }
  }
}

async function findSourceRoot(candidate) {
  if (!candidate) return undefined
  let current = path.resolve(candidate)
  if (path.basename(current).toLowerCase() === 'package.json') current = path.dirname(current)
  for (let depth = 0; depth < 5; depth += 1) {
    const manifestPath = path.join(current, 'package.json')
    if (await isFile(manifestPath)) {
      try {
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        if (manifest.name === '@deepseek-ai/dsh-root') return { root: current, manifest }
      } catch {
        return { root: current, manifest: undefined, invalidManifest: true }
      }
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

export async function validateDshSourcePath(candidate, options = {}) {
  const exec = options.execFile ?? execFileAsync
  const nodePath = options.nodePath ?? await resolveNodePath(exec)
  if (!nodePath) return { status: 'invalid', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, failure: 'NODE_NOT_FOUND' }
  const located = await findSourceRoot(candidate)
  if (!located) return { status: 'missing', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, failure: 'DSH_SOURCE_NOT_FOUND' }
  if (located.invalidManifest) return { status: 'invalid', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, sourceRoot: located.root, failure: 'DSH_MANIFEST_INVALID' }

  const sourceRoot = located.root
  const requiredFiles = ['pnpm-workspace.yaml', path.join('apps', 'cli', 'package.json'), path.join('apps', 'cli', 'src', 'bin.ts')]
  if (typeof located.manifest.scripts?.dsh !== 'string' || !(await Promise.all(requiredFiles.map(relative => isFile(path.join(sourceRoot, relative))))).every(Boolean)) {
    return { status: 'invalid', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, sourceRoot, failure: 'DSH_SOURCE_INVALID' }
  }

  let cliManifest
  try {
    cliManifest = JSON.parse(await readFile(path.join(sourceRoot, 'apps', 'cli', 'package.json'), 'utf8'))
  } catch {
    return { status: 'invalid', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, sourceRoot, failure: 'DSH_MANIFEST_INVALID' }
  }
  if (cliManifest.name !== '@deepseek-ai/dsh' || !parseVersion(cliManifest.version)) {
    return { status: 'invalid', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, sourceRoot, version: cliManifest.version, failure: 'DSH_SOURCE_INVALID' }
  }
  if (!(await isDirectory(path.join(sourceRoot, 'node_modules')))) {
    return { status: 'invalid', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, sourceRoot, version: cliManifest.version, failure: 'DSH_SOURCE_DEPENDENCIES_MISSING' }
  }
  if (!(await isFile(path.join(sourceRoot, 'apps', 'cli', 'lib', 'bin.js')))) {
    return { status: 'invalid', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, sourceRoot, version: cliManifest.version, failure: 'DSH_SOURCE_NOT_BUILT' }
  }
  const pnpmPath = options.pnpmPath ?? await resolveCommand(process.platform === 'win32' ? ['pnpm.cmd', 'pnpm'] : ['pnpm'], exec)
  if (!pnpmPath) {
    return { status: 'invalid', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, sourceRoot, version: cliManifest.version, failure: 'PNPM_NOT_FOUND' }
  }
  const pnpmCliPath = process.platform === 'win32'
    ? (options.pnpmCliPath ?? await resolveWindowsCli(pnpmPath, [
        path.join('node_modules', 'pnpm', 'bin', 'pnpm.mjs'),
        path.join('node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
        path.join('node_modules', 'corepack', 'dist', 'pnpm.js'),
      ]))
    : undefined
  if (process.platform === 'win32' && !pnpmCliPath) {
    return { status: 'invalid', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate, sourceRoot, version: cliManifest.version, failure: 'PNPM_CLI_NOT_FOUND' }
  }
  return {
    status: 'ready', launchMode: 'source', sourceKind: 'manual-source', sourcePath: candidate,
    sourceRoot, nodePath, commandPath: process.platform === 'win32' ? nodePath : pnpmPath,
    commandArgs: process.platform === 'win32' ? [pnpmCliPath, 'dsh'] : ['dsh'], useShell: false, version: cliManifest.version,
  }
}

async function readInstallerSelection(exec = execFileAsync) {
  if (process.platform !== 'win32') return {}
  try {
    const { stdout } = await exec('reg.exe', ['query', 'HKCU\\Software\\DSHDesktop'], { windowsHide: true, timeout: 5_000 })
    const readValue = name => stdout.split(/\r?\n/)
      .find(value => new RegExp(`${name}\\s+REG_SZ`, 'i').test(value))
      ?.replace(new RegExp(`^.*?${name}\\s+REG_SZ\\s+`, 'i'), '').trim()
    return { launchMode: readValue('DshLaunchMode'), sourcePath: readValue('DshSourcePath'), version: readValue('DetectedVersion') }
  } catch {
    return {}
  }
}

async function locateNpx(exec, nodePath, sourceKind = 'official-npx', version = null, options = {}) {
  if (!nodePath) return { status: 'missing', launchMode: 'npx', sourceKind, nodePath: null, failure: 'NODE_NOT_FOUND' }
  const npxPath = await resolveCommand(process.platform === 'win32' ? ['npx.cmd', 'npx'] : ['npx'], exec)
  if (!npxPath) return { status: 'missing', launchMode: 'npx', sourceKind, nodePath, failure: 'NPX_NOT_FOUND' }
  const npxCliPath = process.platform === 'win32'
    ? (options.npxCliPath ?? await resolveWindowsCli(npxPath, [path.join('node_modules', 'npm', 'bin', 'npx-cli.js')]))
    : undefined
  if (process.platform === 'win32' && !npxCliPath) {
    return { status: 'missing', launchMode: 'npx', sourceKind, nodePath, failure: 'NPX_CLI_NOT_FOUND' }
  }
  return {
    status: 'ready', launchMode: 'npx', sourceKind, nodePath, commandPath: process.platform === 'win32' ? nodePath : npxPath,
    commandArgs: process.platform === 'win32' ? [npxCliPath, '--yes', '@deepseek-ai/dsh'] : ['--yes', '@deepseek-ai/dsh'],
    useShell: false, version,
  }
}

export async function locateDsh(options = {}) {
  const exec = options.execFile ?? execFileAsync
  const nodePath = options.nodePath ?? await resolveNodePath(exec)

  if (process.env.DSH_DESKTOP_DSH_PATH) {
    const environmentPackage = await validatePackageCandidate(process.env.DSH_DESKTOP_DSH_PATH, 'environment', nodePath)
    if (environmentPackage) return environmentPackage
  }
  if (options.developmentRoot) {
    const developmentPackage = await validatePackageCandidate(path.join(options.developmentRoot, 'node_modules', '@deepseek-ai', 'dsh'), 'development', nodePath)
    if (developmentPackage?.status === 'ready') return developmentPackage
  }

  const installer = await readInstallerSelection(exec)
  const launchMode = installer.launchMode ?? options.launchMode ?? 'npx'
  const sourcePath = installer.launchMode === 'source' ? installer.sourcePath : options.sourcePath
  if (launchMode === 'source') return await validateDshSourcePath(sourcePath, { ...options, execFile: exec, nodePath })
  return await locateNpx(exec, nodePath, installer.launchMode === 'npx' ? 'installer-npx' : 'official-npx', installer.version ?? null, options)
}

export async function persistDshSelection(launchMode, sourcePath, options = {}) {
  if (process.platform !== 'win32') return
  const exec = options.execFile ?? execFileAsync
  await exec('reg.exe', ['add', 'HKCU\\Software\\DSHDesktop', '/v', 'DshLaunchMode', '/t', 'REG_SZ', '/d', launchMode, '/f'], {
    windowsHide: true, timeout: 5_000,
  })
  if (launchMode === 'source' && sourcePath) {
    await exec('reg.exe', ['add', 'HKCU\\Software\\DSHDesktop', '/v', 'DshSourcePath', '/t', 'REG_SZ', '/d', path.resolve(sourcePath), '/f'], {
      windowsHide: true, timeout: 5_000,
    })
  }
}
