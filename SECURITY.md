# Security and privacy

Dayfold stores private schedules and credentials in the installation's data directory. This public repository contains application source, synthetic tests and example configurations only. Each installation generates different credentials. Never upload a data directory, environment file, generated WorkBuddy configuration, SSH key, database backup or screenshot of a real schedule.

The default Web server binds to loopback. Remote access requires a separately configured HTTPS origin and authentication. Agent and read-only widget tokens have different permissions. Use a separate single-user instance for each person; the project does not provide multi-user account isolation.

Before contributing, run `npm run audit:public -- --git-index` and inspect every staged file. The scanner detects known secrets, paths, binaries and unsafe files; it cannot prove that arbitrary personal prose or schedules are absent. Report bugs with synthetic records and redact tokens, cookies, hostnames and personal paths. For security-sensitive reports use the repository's private vulnerability reporting if available; do not post credentials or an exploitable private deployment in a public issue.

See [security and deployment boundaries](docs/SECURITY.md) and [backup instructions](docs/BACKUP-RECOVERY.md).
