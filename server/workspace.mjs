import { transaction } from './db.mjs'

export function workspaceVersion(db) {
  return { ...db.prepare('SELECT revision,updatedAt FROM workspace_state WHERE singleton=1').get() }
}

// All fields come from one SQLite transaction; independent requests cannot
// accidentally combine tasks from one revision and events from another.
export function workspaceSnapshot(db, api) {
  return transaction(db, () => ({
    ...workspaceVersion(db),
    tasks: api.dispatch('GET', '/tasks', new URLSearchParams(), {}, 'snapshot'),
    events: api.filterEvents(new URLSearchParams()),
    settings: api.getSettings(),
  }))
}
