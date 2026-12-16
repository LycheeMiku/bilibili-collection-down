import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } from '@zip.js/zip.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const OUTPUT_DIR = path.join(ROOT_DIR, '.output')
const RELEASE_DIR = path.join(ROOT_DIR, 'release')
const BUNDLE_NAME = 'collection-down-local'
const BUNDLE_DIR = path.join(RELEASE_DIR, BUNDLE_NAME)
const ZIP_PATH = path.join(RELEASE_DIR, `${BUNDLE_NAME}.zip`)

const SERVER_LAUNCHER_SOURCE = `import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STARTUP_TIMEOUT_MS = 30_000
const DEFAULT_PORT = 3000

function printHelp() {
  console.log(\`
Collection Down — Local Server + WebUI

Usage:
  node server-launcher.mjs [options]

Options:
  --port <number>   Preferred port (default: PORT env or 3000)
  --host <address>  Bind address (default: HOST env or 127.0.0.1)
  --lan             Bind to 0.0.0.0 so devices on the same LAN can access it
  --no-open         Do not automatically open the browser
  -h, --help        Show this help message
\`.trim())
}

function parseArgs(argv) {
  const options = {
    host: process.env.HOST || '127.0.0.1',
    port: process.env.PORT ? Number.parseInt(process.env.PORT, 10) : DEFAULT_PORT,
    noOpen: process.env.NO_OPEN === '1' || process.env.NO_OPEN === 'true',
    help: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      options.help = true
    } else if (arg === '--lan') {
      options.host = '0.0.0.0'
    } else if (arg === '--no-open') {
      options.noOpen = true
    } else if (arg === '--host' && argv[i + 1]) {
      options.host = argv[++i]
    } else if (arg.startsWith('--host=')) {
      options.host = arg.slice('--host='.length)
    } else if (arg === '--port' && argv[i + 1]) {
      options.port = Number.parseInt(argv[++i], 10)
    } else if (arg.startsWith('--port=')) {
      options.port = Number.parseInt(arg.slice('--port='.length), 10)
    }
  }

  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    options.port = DEFAULT_PORT
  }

  return options
}

function checkNodeVersion() {
  const major = Number.parseInt(process.versions.node.split('.')[0] || '0', 10)
  if (major < 18) {
    console.error(\`[Collection Down] Requires Node.js >= 18. Current version: v\${process.versions.node}\`)
    console.error('Download Node.js LTS from https://nodejs.org/')
    process.exit(1)
  }
}

function tryListen(host, port) {
  return new Promise((resolve) => {
    const server = createServer()
    server.unref()
    server.once('error', () => resolve(null))
    server.listen(port, host, () => {
      const address = server.address()
      const boundPort = typeof address === 'object' && address ? address.port : null
      server.close(() => resolve(boundPort))
    })
  })
}

async function findAvailablePort(host, preferredPort) {
  if (preferredPort === 0) {
    const randomPort = await tryListen(host, 0)
    if (randomPort) return randomPort
  } else {
    for (let candidate = preferredPort; candidate < preferredPort + 100 && candidate <= 65535; candidate++) {
      const bound = await tryListen(host, candidate)
      if (bound) return bound
    }
    const fallbackPort = await tryListen(host, 0)
    if (fallbackPort) return fallbackPort
  }
  throw new Error(\`Unable to find an available port on \${host}.\`)
}

function getLanAddresses() {
  const interfaces = os.networkInterfaces()
  const addresses = []
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        addresses.push(entry.address)
      }
    }
  }
  return addresses
}

async function waitForServer(url) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(1_500) })
      if (resp.status < 500) return
    } catch {
      // Wait for Nitro server to bind
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(\`Local server did not become ready within \${STARTUP_TIMEOUT_MS / 1000}s.\`)
}

function openBrowser(url) {
  let command
  let args
  if (process.platform === 'win32') {
    command = 'cmd'
    args = ['/c', 'start', '', url]
  } else if (process.platform === 'darwin') {
    command = 'open'
    args = [url]
  } else {
    command = 'xdg-open'
    args = [url]
  }

  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
    })
    child.on('error', () => {
      // Headless environment or missing browser opener; user can open URL manually.
    })
    child.unref()
  } catch {
    // Ignore browser launch errors
  }
}

async function main() {
  checkNodeVersion()
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    printHelp()
    return
  }

  const serverEntry = path.join(__dirname, '.output', 'server', 'index.mjs')
  const port = await findAvailablePort(options.host, options.port)

  process.env.NODE_ENV = 'production'
  process.env.HOST = options.host
  process.env.NITRO_HOST = options.host
  process.env.PORT = String(port)
  process.env.NITRO_PORT = String(port)

  const handleShutdown = () => {
    console.log('\\n[Collection Down] Shutting down local server...')
    process.exit(0)
  }
  process.on('SIGINT', handleShutdown)
  process.on('SIGTERM', handleShutdown)

  console.log('[Collection Down] Starting local server...')
  await import(pathToFileURL(serverEntry).href)

  const localHost = options.host === '0.0.0.0' || options.host === '::' ? '127.0.0.1' : options.host
  const localUrl = \`http://\${localHost}:\${port}/\`
  await waitForServer(localUrl)

  console.log('')
  console.log('====================================================')
  console.log('  Collection Down Local Server + WebUI is running!')
  console.log(\`  Local:   \${localUrl}\`)
  if (options.host === '0.0.0.0' || options.host === '::') {
    for (const lanIp of getLanAddresses()) {
      console.log(\`  Network: http://\${lanIp}:\${port}/\`)
    }
  } else {
    console.log('  Tip:     Run with --lan to allow phone/LAN access')
  }
  console.log('  Press Ctrl+C to stop the server.')
  console.log('====================================================')
  console.log('')

  if (!options.noOpen) {
    openBrowser(localUrl)
  }
}

main().catch((error) => {
  console.error('[Collection Down] Failed to start:', error instanceof Error ? error.message : error)
  process.exit(1)
})
`

const START_WINDOWS_BAT = [
  '@echo off',
  'setlocal',
  'chcp 65001 >nul',
  'cd /d "%~dp0"',
  '',
  'where node >nul 2>nul',
  'if errorlevel 1 (',
  '  echo [Collection Down] Node.js was not found in PATH.',
  '  echo Please install Node.js 18 or newer from https://nodejs.org/',
  '  pause',
  '  exit /b 1',
  ')',
  '',
  'node "%~dp0server-launcher.mjs" %*',
  'if errorlevel 1 (',
  '  echo.',
  '  echo [Collection Down] Server exited with an error.',
  '  pause',
  ')',
  '',
].join('\r\n')

const START_MACOS_COMMAND = `#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.nvm/versions/node/$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | tail -n 1)/bin:$PATH"
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[Collection Down] Node.js was not found in PATH."
  echo "Please install Node.js 18+ from https://nodejs.org/ or via Homebrew (brew install node)."
  read -r -p "Press Enter to close..."
  exit 1
fi

node ./server-launcher.mjs "$@"
`

const START_LINUX_SH = `#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[Collection Down] Node.js was not found in PATH."
  echo "Please install Node.js 18+ from https://nodejs.org/ or your package manager."
  exit 1
fi

node ./server-launcher.mjs "$@"
`

const README_TXT = `Collection Down — Cross-Platform Local Server + WebUI
=====================================================

环境要求 / Requirements
-----------------------
- Node.js >= 18 (推荐 20 LTS 或 22 LTS): https://nodejs.org/
- 无需再次安装依赖或构建，解压即可运行。

一键启动 / Quick Start
----------------------
- Windows: 双击 start-windows.bat
- macOS:   双击 start-macos.command（如提示未验证开发者，请右键 -> 打开，或在终端执行 ./start-macos.command）
- Linux:   终端执行 ./start-linux.sh

启动后会自动检测可用端口（默认 3000）并自动打开默认浏览器。

常用选项 / Options
------------------
- 允许局域网设备（如手机 / iPad Safari）访问：
    node server-launcher.mjs --lan
    （或在启动脚本后追加 --lan，例如: start-windows.bat --lan）
- 指定端口：
    node server-launcher.mjs --port 8080
- 启动时不自动打开浏览器：
    node server-launcher.mjs --no-open
- 停止服务：
    在终端窗口按 Ctrl + C 即可安全退出。
`

async function collectFiles(dir, baseDir = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await collectFiles(fullPath, baseDir))
    } else if (entry.isFile()) {
      const relativePath = path.relative(baseDir, fullPath).split(path.sep).join('/')
      files.push({ fullPath, relativePath })
    }
  }
  return files
}

async function verifyNodeServerBuild() {
  const serverEntry = path.join(OUTPUT_DIR, 'server', 'index.mjs')
  const publicDir = path.join(OUTPUT_DIR, 'public')
  if (!fsSync.existsSync(serverEntry) || !fsSync.existsSync(publicDir)) {
    throw new Error('Missing .output/server/index.mjs or .output/public. Run "yarn build" first.')
  }

  const nitroMetaPath = path.join(OUTPUT_DIR, 'nitro.json')
  if (fsSync.existsSync(nitroMetaPath)) {
    const nitroMeta = JSON.parse(await fs.readFile(nitroMetaPath, 'utf8'))
    if (nitroMeta.preset && nitroMeta.preset !== 'node-server') {
      throw new Error(`Expected Nitro preset "node-server", got "${nitroMeta.preset}". Run "yarn build" instead of a platform preset.`)
    }
  }
}

async function createBundle() {
  await verifyNodeServerBuild()

  await fs.mkdir(RELEASE_DIR, { recursive: true })
  await fs.rm(BUNDLE_DIR, { recursive: true, force: true })
  await fs.rm(ZIP_PATH, { force: true })
  await fs.mkdir(BUNDLE_DIR, { recursive: true })

  await fs.cp(OUTPUT_DIR, path.join(BUNDLE_DIR, '.output'), { recursive: true })

  await fs.writeFile(path.join(BUNDLE_DIR, 'server-launcher.mjs'), SERVER_LAUNCHER_SOURCE, 'utf8')
  await fs.writeFile(path.join(BUNDLE_DIR, 'start-windows.bat'), START_WINDOWS_BAT, 'utf8')
  await fs.writeFile(path.join(BUNDLE_DIR, 'start-macos.command'), START_MACOS_COMMAND, 'utf8')
  await fs.writeFile(path.join(BUNDLE_DIR, 'start-linux.sh'), START_LINUX_SH, 'utf8')
  await fs.writeFile(path.join(BUNDLE_DIR, 'README.txt'), README_TXT, 'utf8')

  await fs.chmod(path.join(BUNDLE_DIR, 'start-macos.command'), 0o755).catch(() => {})
  await fs.chmod(path.join(BUNDLE_DIR, 'start-linux.sh'), 0o755).catch(() => {})

  const files = await collectFiles(BUNDLE_DIR)
  const writer = new Uint8ArrayWriter()
  const zipWriter = new ZipWriter(writer, {
    useWebWorkers: false,
    level: 6,
  })

  for (const file of files) {
    const content = new Uint8Array(await fs.readFile(file.fullPath))
    const isExecutable = file.relativePath === 'start-macos.command' || file.relativePath === 'start-linux.sh'
    await zipWriter.add(`${BUNDLE_NAME}/${file.relativePath}`, new Uint8ArrayReader(content), {
      msDosCompatible: false,
      unixMode: isExecutable ? 0o755 : 0o644,
    })
  }

  await zipWriter.close()
  const zipBytes = await writer.getData()
  await fs.writeFile(ZIP_PATH, zipBytes)

  const sizeMb = (zipBytes.byteLength / (1024 * 1024)).toFixed(2)
  console.log(`[package:local] Directory: ${BUNDLE_DIR}`)
  console.log(`[package:local] Archive:   ${ZIP_PATH} (${sizeMb} MB, ${files.length} files)`)
}

createBundle().catch((error) => {
  console.error('[package:local] Failed:', error instanceof Error ? error.message : error)
  process.exit(1)
})
