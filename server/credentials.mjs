import { defaultDataDir, loadCredentials } from './db.mjs'

const field = {
  password: 'password',
  token: 'token',
  'widget-token': 'widgetToken',
}[process.argv[2]]
if (!field) {
  console.error('用法：node server/credentials.mjs password|token|widget-token')
  process.exitCode = 1
} else {
  console.log(loadCredentials(defaultDataDir)[field])
}
