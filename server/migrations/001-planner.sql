CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  startAt TEXT,
  dueAt TEXT,
  priority TEXT NOT NULL CHECK (priority IN ('low','medium','high')),
  status TEXT NOT NULL CHECK (status IN ('todo','in_progress','completed','cancelled')),
  progress INTEGER NOT NULL CHECK (progress BETWEEN 0 AND 100),
  estimateMinutes INTEGER,
  reminderMinutes INTEGER,
  tags TEXT NOT NULL DEFAULT '[]',
  project TEXT NOT NULL DEFAULT '',
  sortOrder INTEGER NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX tasks_due ON tasks(dueAt);
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  startAt TEXT NOT NULL,
  endAt TEXT NOT NULL CHECK(endAt > startAt),
  reminderMinutes INTEGER,
  taskId TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX events_times ON events(startAt, endAt);
CREATE INDEX events_task ON events(taskId);
CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id = 1), urgentDays INTEGER NOT NULL, timezone TEXT NOT NULL, theme TEXT NOT NULL);
CREATE TABLE logs (id INTEGER PRIMARY KEY, createdAt TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, entityId TEXT, summary TEXT NOT NULL, outcome TEXT NOT NULL);
CREATE TABLE requests (actor TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(actor, key));
CREATE TABLE sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
CREATE TABLE tickets (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
