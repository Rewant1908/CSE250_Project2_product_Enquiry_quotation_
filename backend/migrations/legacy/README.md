# Legacy migrations (archived, do not run)

These are the hand-applied SQL files from before Milestone 1. They are kept for
history only. Their combined effect is captured in `../001_baseline.sql`.

| File | Originally at |
|---|---|
| `root_schema.sql` | `database/schema.sql` |
| `root_migration_v2.sql` | `database/migration_v2.sql` (adds the 3 triggers) |
| `root_migration_v3.sql` | `database/migration_v3.sql` |
| `root_migration_v4.sql` | `database/migration_v4.sql` |
| `backend_migration_v3.sql` | `backend/database/migration_v3.sql` |
| `backend_migration_v4.sql` | `backend/database/migration_v4.sql` |
| `backend_migration_v5.sql` | `backend/database/migration_v5.sql` |

To change the schema, add a new numbered file in `backend/migrations/`
(for example `004_add_x.sql`) and run `npm run migrate`.
