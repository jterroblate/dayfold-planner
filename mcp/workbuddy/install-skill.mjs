import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const name = 'dayfold-planner'
const source = new URL('./dayfold-planner/SKILL.md', import.meta.url)

async function info(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export async function installSkill(configDir = join(homedir(), '.workbuddy')) {
  if (!(await info(configDir))?.isDirectory())
    throw Error('请先在此账户启动 WorkBuddy。')
  const skills = join(configDir, 'skills'),
    target = join(skills, name)
  for (const folder of [skills, target]) {
    const entry = await info(folder)
    if (entry && !entry.isDirectory())
      throw Error('请核对日程技能的安装目录：' + folder)
    if (!entry) await mkdir(folder, { mode: 0o700 })
  }

  const file = join(target, 'SKILL.md'),
    old = await info(file)
  if (old && !old.isFile()) throw Error('安装位置已有同名的非普通文件。')
  if (old && (await readFile(file)).equals(await readFile(source)))
    return { file, changed: false }

  let backup = null
  if (old) {
    const backups = join(configDir, 'dayfold-skill-backups')
    await mkdir(backups, { mode: 0o700, recursive: true })
    backup = join(await mkdtemp(join(backups, 'previous-')), 'SKILL.md')
    await copyFile(file, backup, constants.COPYFILE_EXCL)
  }
  const staged = join(target, '.dayfold-' + randomUUID() + '.tmp')
  try {
    await copyFile(source, staged, constants.COPYFILE_EXCL)
    await rename(staged, file)
  } finally {
    await rm(staged, { force: true })
  }
  return { file, changed: true, backup }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const result = await installSkill()
    console.log(
      (result.changed ? '已安装日程技能：' : '日程技能已是当前版本：') +
        result.file,
    )
    if (result.backup) console.log('保留了原技能文件：' + result.backup)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
