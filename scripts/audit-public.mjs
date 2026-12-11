#!/usr/bin/env node
// Inspect publication bytes without printing matching values or reading runtime credentials.
import { execFileSync } from 'node:child_process'
import { readFile, readdir, lstat, realpath } from 'node:fs/promises'
import { resolve, relative, sep, basename, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'

const maxFileBytes = 8 * 1024 * 1024
const maxTotalBytes = 64 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const genericRules = [
  ['private-key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ['cloud-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['api-secret', /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/g],
  ['local-home-path', /\/(?:Users|home)\/[^\s/<>"'`]+\//g],
  ['local-volume-path', /\/Volumes\/[^\r\n<>"'`]+/g],
  ['local-temp-path', /\/(?:private\/)?var\/(?:folders|tmp)\/[^\s<>"'`]+/g],
  ['windows-home-path', /\b[A-Za-z]:\\{1,2}Users\\{1,2}[^\\\s<>"'`]+\\{1,2}/g],
]
const badSegments = new Set(['.planner', '.private', '.deploy', '.data', '.git', 'node_modules', 'dist', 'release', '__pycache__', 'xcuserdata', 'deriveddata'])
const forbiddenNames = /^(?:\.DS_Store|\.netrc|\.npmrc|\.git-credentials|credentials(?:\.[^.]+)?\.json|tokens?\.json|known_hosts|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*\.(?:sqlite(?:3)?(?:-wal|-shm)?|db(?:-wal|-shm)?|pem|p12|pfx|key|kdbx|pyc|log))$/i
const ipv4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g
const mail = /\b[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const lineAt = (text, index) => text.slice(0, index).split('\n').length
const safeName = value => value.replace(/[\r\n\u0000-\u001f\u007f]/g, '?')

function invalidPath(path) {
  return !path || isAbsolute(path) || /^[A-Za-z]:/.test(path) || path.includes('\\') ||
    path.split('/').some(part => part === '..' || part === '.' || !part) || /[\u0000-\u001f\u007f]/.test(path)
}
function nameRule(path) {
  if (invalidPath(path)) return 'unsafe-path'
  const parts = path.split('/')
  if (parts.some(part => badSegments.has(part.toLowerCase()))) return 'generated-or-private-directory'
  const name = basename(path)
  if (forbiddenNames.test(name)) return 'private-or-generated-file'
  if (/^\.env(?:\..*)?$/i.test(name) && !/^\.env\.(?:example|sample|template)$/i.test(name)) return 'environment-file'
  return null
}
function allowedIp(address, text, index, path) {
  const numbers = address.split('.').map(Number)
  if (numbers.some(number => number > 255)) return true
  const [a,b] = numbers
  // RFC 6598 boundary fixture; this is not a deployment or discovered host.
  if (['tests/iphone-lan.test.mjs', 'scripts/audit-public.mjs'].includes(path) && address === '100.64.0.1') return true
  if (a === 127 || address === '0.0.0.0') return true
  if ((a === 192 && b === 0 && numbers[2] === 2) ||
      (a === 198 && b === 51 && numbers[2] === 100) || (a === 203 && b === 0 && numbers[2] === 113)) return true
  // Generic network policy ranges are not machine addresses.
  const after = text.slice(index + address.length)
  const networks = [[[10,0,0,0], '/8'], [[172,16,0,0], '/12'], [[192,168,0,0], '/16']]
  if (networks.some(([parts, mask]) => address === parts.join('.') && after.startsWith(mask))) return true
  return false
}
function allowedMail(value) {
  const domain = value.split('@').at(-1).toLowerCase()
  return /^[234]x\.(?:png|jpg|jpeg|webp|gif)$/.test(domain) || /(?:^|\.)(?:example\.(?:com|org|net)|example|invalid|test)$/.test(domain) ||
    /^(?:example|test|phone)\.ngrok-free\.dev$/.test(domain) || domain === 'users.noreply.github.com'
}
function issue(list, path, rule, line) {
  const item = { path: safeName(path), rule, ...(line ? { line } : {}) }
  if (!list.some(prior => JSON.stringify(prior) === JSON.stringify(item))) list.push(item)
}
export function inspectEntry({ path, bytes, mode = 'file' }, { privatePatterns = [], sourceArchive = false } = {}) {
  const findings = []
  // The source bundle adds exactly one documented root; retain the original path for privacy checks.
  const policyPath = sourceArchive && path.startsWith('dayfold-planner/') ? path.slice('dayfold-planner/'.length) : path
  const named = nameRule(path)
  if (named) issue(findings, path, named)
  if (mode !== 'file') { issue(findings, path, 'non-regular-file'); return findings }
  if (bytes.length > maxFileBytes) { issue(findings, path, 'oversized-file'); return findings }
  let text
  try { text = decoder.decode(bytes) } catch { issue(findings, path, 'binary-or-invalid-utf8'); return findings }
  if (text.includes('\0')) { issue(findings, path, 'binary-or-invalid-utf8'); return findings }
  if (text.startsWith('SQLite format 3')) issue(findings, path, 'sqlite-database')
  for (const [rule, pattern] of genericRules) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) issue(findings, path, rule, lineAt(text, match.index))
  }
  for (const match of text.matchAll(ipv4)) if (!allowedIp(match[0], text, match.index, policyPath))
    issue(findings, path, 'non-documentation-ipv4', lineAt(text, match.index))
  for (const match of text.matchAll(mail)) if (!allowedMail(match[0]))
    issue(findings, path, 'non-example-email', lineAt(text, match.index))
  for (const pattern of privatePatterns) {
    let start = 0, index
    while ((index = text.indexOf(pattern, start)) >= 0) {
      issue(findings, path, 'private-denylist-match', lineAt(text, index)); start = index + pattern.length
    }
    if (path.includes(pattern)) issue(findings, path, 'private-denylist-path')
  }
  return findings
}

async function directoryEntries(root) {
  const entries = []
  async function walk(dir) {
    for (const name of (await readdir(dir)).sort()) {
      if (dir === root && name === '.git') continue // Git metadata is inspected separately in index mode.
      const file = resolve(dir, name), info = await lstat(file)
      const path = relative(root, file).split(sep).join('/')
      if (info.isSymbolicLink()) { entries.push({ path, bytes: Buffer.alloc(0), mode: 'symlink' }); continue }
      if (nameRule(path)) { entries.push({ path, bytes: Buffer.alloc(0) }); continue }
      if (info.isDirectory()) { await walk(file); continue }
      if (!info.isFile()) { entries.push({ path, bytes: Buffer.alloc(0), mode: 'other' }); continue }
      entries.push({ path, bytes: info.size <= maxFileBytes ? await readFile(file) : Buffer.alloc(maxFileBytes + 1) })
    }
  }
  await walk(root)
  return entries
}
function indexEntries(root) {
  const top = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim()
  if (resolve(top) !== root) throw Error('Git index mode requires the repository root, not a subtree')
  const index = execFileSync('git', ['-C', root, 'ls-files', '--stage', '-z'], { encoding: 'utf8', maxBuffer: maxTotalBytes })
  const entries = index.split('\0').filter(Boolean).map(record => {
    const match = /^(\d+) ([0-9a-f]+) (\d+)\t([\s\S]+)$/.exec(record)
    if (!match) throw Error('Git index format is not supported')
    const [, mode, oid, stage, path] = match
    if (stage !== '0' || !['100644','100755'].includes(mode)) return { path, bytes: Buffer.alloc(0), mode: 'non-regular-index-entry' }
    if (nameRule(path)) return { path, bytes: Buffer.alloc(0) }
    const size = Number(execFileSync('git', ['-C', root, 'cat-file', '-s', oid], { encoding: 'utf8' }).trim())
    return { path, bytes: size <= maxFileBytes
      ? execFileSync('git', ['-C', root, 'cat-file', 'blob', oid], { maxBuffer: maxFileBytes + 1 })
      : Buffer.alloc(maxFileBytes + 1) }
  })
  if (!entries.length) throw Error('Git index is empty; stage the reviewed publication files first')
  return entries
}
function zipEntries(archive) {
  const program = `import sys,json,base64,zipfile,stat\nrows=[]\nwith zipfile.ZipFile(sys.argv[1]) as z:\n if z.comment: rows.append({'path':'archive-comment.txt','bytes':base64.b64encode(z.comment).decode()})\n for i in z.infolist():\n  mode=(i.external_attr>>16)&0xffff\n  if i.is_dir() and (not mode or stat.S_ISDIR(mode) or (mode & 0o170000)==0): continue\n  regular=not mode or stat.S_ISREG(mode) or (mode & 0o170000)==0\n  kind='file' if regular else 'symlink-or-special'\n  if i.file_size>8388608: b=b'x'*8388609\n  else: b=z.read(i)\n  rows.append({'path':i.filename,'mode':kind,'bytes':base64.b64encode(b).decode(),'extra':bool(i.extra),'comment':bool(i.comment)})\n  if sum(len(r['bytes']) for r in rows)>89478486: raise ValueError('Archive exceeds audit budget')\nprint(json.dumps(rows))\n`
  const raw = execFileSync('python3', ['-c', program, archive], { encoding: 'utf8', maxBuffer: maxTotalBytes * 2, stdio: ['ignore','pipe','pipe'] })
  return JSON.parse(raw).map(entry => ({ ...entry, bytes: Buffer.from(entry.bytes, 'base64') }))
}
async function loadPrivatePatterns(file, root) {
  if (!file) return []
  const absolute = await realpath(file), within = relative(root, absolute)
  if (!within || (!within.startsWith('..' + sep) && !isAbsolute(within))) throw Error('Private denylist must be outside the publication root')
  const info = await lstat(absolute)
  if (!info.isFile() || info.size > 1024 * 1024) throw Error('Invalid private denylist')
  const patterns = JSON.parse(await readFile(absolute, 'utf8'))
  if (!Array.isArray(patterns) || patterns.some(item => typeof item !== 'string' || !item.length || item.length > 4096)) throw Error('Invalid private denylist')
  return patterns
}
export async function auditPublic({ rootDir = '.', gitIndex = false, archive, denylistFile } = {}) {
  const root = await realpath(resolve(rootDir))
  const privatePatterns = await loadPrivatePatterns(denylistFile, root)
  const entries = archive ? zipEntries(resolve(archive)) : gitIndex ? indexEntries(root) : await directoryEntries(root)
  const sourceArchive = Boolean(archive) && entries.length > 0 && entries.every(entry => entry.path.startsWith('dayfold-planner/'))
  const findings = []
  let totalBytes = 0
  for (const entry of entries) {
    totalBytes += entry.bytes.length
    if (totalBytes > maxTotalBytes) throw Error('Publication exceeds audit budget')
    findings.push(...inspectEntry(entry, { privatePatterns, sourceArchive }))
    if (entry.extra || entry.comment) issue(findings, entry.path, 'archive-extra-metadata')
  }
  // Existing commit metadata is public too. Never print author names, emails or bodies.
  if (gitIndex) {
    let history = ''
    try { history = execFileSync('git', ['-C', root, 'log', '--all', '--format=%an%n%ae%n%cn%n%ce%n%B'], { encoding: 'utf8', maxBuffer: maxTotalBytes, stdio: ['ignore','pipe','pipe'] }) } catch {}
    if (history) findings.push(...inspectEntry({ path: 'git-history-metadata.txt', bytes: Buffer.from(history) }, { privatePatterns }))
  }
  const redacted = findings.map(finding => ({ ...finding, path: privatePatterns.reduce((path, pattern) => path.replaceAll(pattern, '[redacted]'), finding.path) }))
  return { passed: findings.length === 0, mode: archive ? 'zip' : gitIndex ? 'git-index' : 'directory', files: entries.length, totalBytes, findings: redacted }
}
async function main() {
  const options = { denylistFile: process.env.PUBLIC_AUDIT_DENYLIST_FILE }
  const args = process.argv.slice(2)
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--git-index') options.gitIndex = true
    else if (args[i] === '--root' && args[i + 1]) options.rootDir = args[++i]
    else if (args[i] === '--archive' && args[i + 1]) options.archive = args[++i]
    else if (args[i] === '--help') {
      console.log('node scripts/audit-public.mjs [--root DIR] [--git-index | --archive SOURCE.zip]\nDefault directory mode scans all files except root Git metadata. Git index mode scans staged blob bytes and existing commit metadata. ZIP mode requires Python 3 and never extracts files. Optional PUBLIC_AUDIT_DENYLIST_FILE points to a private JSON string array outside the publication root. Matching values are never printed. No scanner can prove all personal content absent; manually review the manifest too.')
      return
    } else throw Error('Unknown or incomplete audit option')
  }
  if (options.gitIndex && options.archive) throw Error('Choose Git index or ZIP mode')
  const report = await auditPublic(options)
  console.log(JSON.stringify(report, null, 2))
  if (!report.passed) process.exitCode = 1
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(() => { console.error('Public audit failed before completion; no matching values or private paths were printed.'); process.exitCode = 1 })
