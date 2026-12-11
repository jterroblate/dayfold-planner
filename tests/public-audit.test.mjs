import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { inspectEntry, auditPublic } from '../scripts/audit-public.mjs'

const bytes = value => Buffer.from(value)
const inspect = (path, content, opts) => inspectEntry({ path, bytes: bytes(content) }, opts)
async function fixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'dayfold-public-audit-'))
  const root = join(parent, 'publication'); await mkdir(root)
  t.after(() => rm(parent, { recursive: true, force: true }))
  return { parent, root }
}
const git = (root, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + join(root, '.disabled-test-hooks'), '-C', root, ...args], { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] })

test('publication allows synthetic documentation addresses and generic network policy CIDRs', () => {
  const content = ['https://planner.example.com', 'http://127.0.0.1:4173', 'https://203.0.113.8',
    'https://192.0.2.8', 'https://198.51.100.8', 'author@example.org',
    [10,0,0,0].join('.') + '/8', [172,16,0,0].join('.') + '/12', [192,168,0,0].join('.') + '/16'].join('\n')
  assert.deepEqual(inspect('docs/DEPLOYMENT.md', content), [])
  assert.deepEqual(inspect('.env.example', 'PLANNER_TOKEN=replace-with-a-random-token'), [])
})

test('a documented RFC 6598 boundary fixture is scoped and never overrides the private denylist', () => {
  const address = [100,64,0,1].join('.')
  assert.deepEqual(inspect('tests/iphone-lan.test.mjs', address), [])
  assert.ok(inspect('config.txt', address).some(item => item.rule === 'non-documentation-ipv4'))
  assert.ok(inspect('tests/iphone-lan.test.mjs', address, { privatePatterns: [address] })
    .some(item => item.rule === 'private-denylist-match'))
})

test('publication blocks runtime files, Git internals, private keys and binary databases', () => {
  for (const path of ['credentials.json', 'config/tokens.json', '.env', '.env.production', '.planner/db.sqlite',
    'notes.sqlite-wal', '.ENV.PRODUCTION', '.PLANNER/data.json', '.private/dayfold-access.json', 'key.pem', 'id_ed25519', '.DS_Store', 'node_modules/pkg/index.js', '.git/config'])
    assert.ok(inspect(path, '{}').length, path)
  assert.ok(inspect('data.txt', 'SQLite format 3').some(item => item.rule === 'sqlite-database'))
  assert.ok(inspectEntry({ path: 'photo.png', bytes: Buffer.from([137,80,78,71,0]) }).length)
})

test('publication detects secret signatures without returning their values', () => {
  const values = ['ghp_' + 'A'.repeat(40), 'sk-' + 'B'.repeat(40),
    ['-----BEGIN', 'PRIVATE KEY-----'].join(' '), 'AKIA' + 'Z'.repeat(16)]
  for (const value of values) {
    const result = inspect('accidental.txt', value)
    assert.ok(result.length)
    assert.equal(JSON.stringify(result).includes(value), false)
  }
})

test('publication blocks local home/temp and Windows profile paths and concrete LAN hosts', () => {
  const local = '/' + ['Users','private-person','notes'].join('/')
  const temporary = '/' + ['var','folders','temporary-cache','file'].join('/')
  const windows = ['C:', 'Users', 'private-person', 'notes'].join('\\')
  for (const value of [local, temporary, windows, [192,168,10,24].join('.'), ['private-person', 'personal-mail.examplemail.org'].join('@')])
    assert.ok(inspect('config.txt', value).length)
})

test('directory audit rejects links, cannot escape its root and does not follow target credentials', async t => {
  const { parent, root } = await fixture(t)
  const secret = 'private value outside publication'
  await writeFile(join(parent, 'outside.json'), secret)
  await symlink(join(parent, 'outside.json'), join(root, 'settings-link'))
  const result = await auditPublic({ rootDir: root })
  assert.equal(result.passed, false)
  assert.ok(result.findings.some(item => item.rule === 'non-regular-file'))
  assert.equal(JSON.stringify(result).includes(secret), false)
})

test('private denylist remains outside the publication and matching values are redacted', async t => {
  const { parent, root } = await fixture(t)
  const secret = ['private', 'owner', 'identifier'].join('-')
  const denylist = join(parent, 'private-deny.json')
  await writeFile(denylist, JSON.stringify([secret]))
  await writeFile(join(root, secret + '.txt'), 'line one\n' + secret)
  const result = await auditPublic({ rootDir: root, denylistFile: denylist })
  assert.equal(result.passed, false)
  assert.equal(result.findings.find(item => item.rule === 'private-denylist-match').line, 2)
  assert.equal(JSON.stringify(result).includes(secret), false)
  await writeFile(join(root, 'bad-deny.json'), JSON.stringify([secret]))
  await assert.rejects(auditPublic({ rootDir: root, denylistFile: join(root, 'bad-deny.json') }), /outside/)
})

test('Git audit examines staged blob bytes rather than a cleaner working copy', async t => {
  const { root } = await fixture(t)
  git(root, 'init', '-q')
  const token = 'github_pat_' + 'A'.repeat(48)
  await writeFile(join(root, 'index.txt'), token)
  git(root, 'add', 'index.txt')
  await writeFile(join(root, 'index.txt'), 'working copy was cleaned')
  const result = await auditPublic({ rootDir: root, gitIndex: true })
  assert.equal(result.passed, false)
  assert.ok(result.findings.some(item => item.rule === 'github-token'))
  assert.equal(JSON.stringify(result).includes(token), false)
  git(root, 'add', 'index.txt')
  assert.equal((await auditPublic({ rootDir: root, gitIndex: true })).passed, true)
})

test('Git audit rejects staged symlinks and empty indexes', async t => {
  const { parent, root } = await fixture(t)
  git(root, 'init', '-q')
  await assert.rejects(auditPublic({ rootDir: root, gitIndex: true }), /empty/)
  await writeFile(join(parent, 'target'), 'synthetic')
  await symlink(join(parent, 'target'), join(root, 'link'))
  git(root, 'add', 'link')
  assert.equal((await auditPublic({ rootDir: root, gitIndex: true })).passed, false)
})

test('Git audit checks commit identities even after secret content was removed', async t => {
  const { root } = await fixture(t)
  git(root, 'init', '-q')
  git(root, 'config', 'user.name', 'Synthetic Contributor')
  git(root, 'config', 'user.email', 'synthetic@example.org')
  await writeFile(join(root, 'file.md'), 'safe text')
  git(root, 'add', 'file.md'); git(root, 'commit', '-qm', 'Create safe publication')
  assert.equal((await auditPublic({ rootDir: root, gitIndex: true })).passed, true)
  git(root, 'config', 'user.email', ['private-person', 'personal-mail.examplemail.org'].join('@'))
  git(root, 'commit', '--allow-empty', '-qm', 'Synthetic identity audit')
  const result = await auditPublic({ rootDir: root, gitIndex: true })
  assert.equal(result.passed, false)
  assert.ok(result.findings.some(item => item.path === 'git-history-metadata.txt' && item.rule === 'non-example-email'))
})

const makeZip = (file, entries) => execFileSync('python3', ['-c', `import json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],'w') as z:\n for p,c in json.loads(sys.argv[2]): z.writestr(p,c)\n`, file, JSON.stringify(entries)], { stdio: ['ignore','pipe','pipe'] })
test('ZIP audit scans publication bytes without extracting unsafe paths or private files', { skip: spawnSync('python3', ['--version']).status !== 0 }, async t => {
  const { parent, root } = await fixture(t)
  const archive = join(parent, 'source.zip')
  makeZip(archive, [['dayfold/README.md', 'Safe source']])
  assert.equal((await auditPublic({ rootDir: root, archive })).passed, true)
  makeZip(archive, [['../escape.txt', 'unsafe'], ['dayfold/credentials.json', 'hidden private data']])
  const result = await auditPublic({ rootDir: root, archive })
  assert.equal(result.passed, false)
  assert.ok(result.findings.some(item => item.rule === 'unsafe-path'))
  assert.ok(result.findings.some(item => item.rule === 'private-or-generated-file'))
  execFileSync('python3', ['-c', `import sys,zipfile,stat\nwith zipfile.ZipFile(sys.argv[1],'w') as z:\n for p in ['file-link','directory-link/']:\n  i=zipfile.ZipInfo(p); i.create_system=3; i.external_attr=(stat.S_IFLNK | 0o777)<<16\n  z.writestr(i,'../outside')\n`, archive], { stdio: ['ignore','pipe','pipe'] })
  const links = await auditPublic({ rootDir: root, archive })
  assert.equal(links.passed, false)
  assert.equal(links.findings.filter(item => item.rule === 'non-regular-file').length, 2)
})

test('the exact source ZIP root preserves scoped RFC fixtures without widening the exemption', { skip: spawnSync('python3', ['--version']).status !== 0 }, async t => {
  const { parent, root } = await fixture(t)
  const archive = join(parent, 'source.zip')
  const address = [100,64,0,1].join('.')
  for (const name of ['tests/iphone-lan.test.mjs', 'scripts/audit-public.mjs']) {
    makeZip(archive, [['dayfold-planner/' + name, address]])
    assert.equal((await auditPublic({ rootDir: root, archive })).passed, true)
  }
  for (const name of ['another-project/tests/iphone-lan.test.mjs', 'dayfold-planner/another/tests/iphone-lan.test.mjs', 'dayfold-planner/config.txt']) {
    makeZip(archive, [[name, address]])
    assert.ok((await auditPublic({ rootDir: root, archive })).findings.some(item => item.rule === 'non-documentation-ipv4'))
  }
  assert.ok(inspect('dayfold-planner/tests/iphone-lan.test.mjs', address).some(item => item.rule === 'non-documentation-ipv4'))
  makeZip(archive, [['dayfold-planner/tests/iphone-lan.test.mjs', address]])
  const denylist = join(parent, 'private-deny.json')
  await writeFile(denylist, JSON.stringify([address]))
  assert.ok((await auditPublic({ rootDir: root, archive, denylistFile: denylist })).findings.some(item => item.rule === 'private-denylist-match'))
})

test('CLI failures never include matched secret or absolute source paths', async t => {
  const { root } = await fixture(t)
  const token = 'ghp_' + 'C'.repeat(40)
  await writeFile(join(root, 'oops.txt'), token)
  const output = spawnSync(process.execPath, [resolve('scripts/audit-public.mjs'), '--root', root], { encoding: 'utf8' })
  assert.equal(output.status, 1)
  assert.ok(output.stdout.includes('github-token'))
  assert.equal((output.stdout + output.stderr).includes(token), false)
  assert.equal((output.stdout + output.stderr).includes(root), false)
})
