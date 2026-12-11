// Deterministic, metadata-free release archives from audited Git index blobs.
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { auditPublic } from './audit-public.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const audit = await auditPublic({ rootDir: root, gitIndex: true, denylistFile: process.env.PUBLIC_AUDIT_DENYLIST_FILE })
if (!audit.passed) { console.error(JSON.stringify(audit)); process.exit(1) }
const index = execFileSync('git', ['-C', root, 'ls-files', '--stage', '-z'], { encoding: 'utf8' })
const entries = index.split('\0').filter(Boolean).map(row => {
  const [, mode, oid, stage, name] = /^(\d+) ([0-9a-f]+) (\d+)\t([\s\S]+)$/.exec(row)
  if (stage !== '0' || !['100644', '100755'].includes(mode)) throw Error('Only regular staged files can be packaged.')
  return { name, executable: mode === '100755', bytes: execFileSync('git', ['-C', root, 'cat-file', 'blob', oid]).toString('base64') }
})
const out = join(root, 'release', 'public-source')
await mkdir(out, { recursive: true })
const bundles = [
  ['dayfold-planner-source.zip', entries.map(entry => ({ ...entry, name: 'dayfold-planner/' + entry.name }))],
  ['dayfold-workbuddy-connector.zip', entries.filter(entry => /^mcp\/workbuddy\/(connector-meta\.json|mcp\.json|token-schema\.json|icon\.svg|skills\/)/.test(entry.name))
    .map(entry => ({ ...entry, name: entry.name.slice('mcp/workbuddy/'.length) }))],
  ['dayfold-workbuddy-skill.zip', entries.filter(entry => entry.name === 'mcp/workbuddy/dayfold-planner/SKILL.md')
    .map(entry => ({ ...entry, name: 'dayfold-planner/SKILL.md' }))],
]
const program = `import sys,json,zipfile,base64\np=json.load(sys.stdin)\nwith zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED,compresslevel=9) as z:\n for e in sorted(p,key=lambda e:e['name']):\n  i=zipfile.ZipInfo(e['name'],date_time=(2000,1,1,0,0,0));i.create_system=3;i.external_attr=(0o100755 if e['executable'] else 0o100644)<<16;i.compress_type=zipfile.ZIP_DEFLATED\n  z.writestr(i,base64.b64decode(e['bytes']))\n`
const sums = []
for (const [name, files] of bundles) {
  if (!files.length) throw Error('Empty release bundle: ' + name)
  const archive = join(out, name)
  execFileSync('python3', ['-c', program, archive], { input: JSON.stringify(files), maxBuffer: 16 * 1024 * 1024 })
  const checked = await auditPublic({ rootDir: root, archive, denylistFile: process.env.PUBLIC_AUDIT_DENYLIST_FILE })
  if (!checked.passed) { console.error(JSON.stringify(checked)); process.exit(1) }
  sums.push(createHash('sha256').update(await readFile(archive)).digest('hex') + '  ' + name)
  console.log(name + ': ' + files.length + ' audited source files')
}
await writeFile(join(out, 'SHA256SUMS.txt'), sums.join('\n') + '\n')
console.log('Release archives contain no Git directory, build products, local timestamps, UID/GID metadata or runtime data.')
