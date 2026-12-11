ALTER TABLE tasks ADD COLUMN startReminderMinutes INTEGER
  CHECK (startReminderMinutes BETWEEN 0 AND 43200);
