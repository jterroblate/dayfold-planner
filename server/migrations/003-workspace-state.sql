CREATE TABLE workspace_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  revision INTEGER NOT NULL CHECK(revision>=0),
  updatedAt TEXT NOT NULL
);
INSERT INTO workspace_state VALUES(1,0,strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TRIGGER tasks_revision_insert AFTER INSERT ON tasks BEGIN
  UPDATE workspace_state SET revision=revision+1,updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton=1;
END;
CREATE TRIGGER tasks_revision_update AFTER UPDATE ON tasks BEGIN
  UPDATE workspace_state SET revision=revision+1,updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton=1;
END;
CREATE TRIGGER tasks_revision_delete AFTER DELETE ON tasks BEGIN
  UPDATE workspace_state SET revision=revision+1,updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton=1;
END;
CREATE TRIGGER events_revision_insert AFTER INSERT ON events BEGIN
  UPDATE workspace_state SET revision=revision+1,updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton=1;
END;
CREATE TRIGGER events_revision_update AFTER UPDATE ON events BEGIN
  UPDATE workspace_state SET revision=revision+1,updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton=1;
END;
CREATE TRIGGER events_revision_delete AFTER DELETE ON events BEGIN
  UPDATE workspace_state SET revision=revision+1,updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton=1;
END;
CREATE TRIGGER settings_revision_insert AFTER INSERT ON settings BEGIN
  UPDATE workspace_state SET revision=revision+1,updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton=1;
END;
CREATE TRIGGER settings_revision_update AFTER UPDATE ON settings BEGIN
  UPDATE workspace_state SET revision=revision+1,updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton=1;
END;
CREATE TRIGGER settings_revision_delete AFTER DELETE ON settings BEGIN
  UPDATE workspace_state SET revision=revision+1,updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton=1;
END;
