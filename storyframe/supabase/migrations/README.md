# Migrations are forward-only

Every `.sql` file here is applied in filename order, and a file that has reached
the `story-frame` branch is treated as applied. The hosted project records the
versions it ran in `supabase_migrations.schema_migrations`; CI cannot read that
table, so it uses the base commit as the record: any migration already present
there is considered applied.

## Rules

- Never edit, delete, or rename a migration that exists on the base branch.
  Changing it makes every environment that already ran it disagree with every
  environment that has not.
- Fix forward with a new file named `YYYYMMDDHHMMSS_snake_case.sql`, using a
  timestamp later than every existing file. `verify:sql` and the launch check
  reject malformed or duplicate timestamps.
- Migrations are applied out of band, not by the app at boot.
- An application rollback does not roll the schema back. Keep old code
  compatible with the new schema, or ship a forward migration. Restoring the
  database is a Phase 22 decision, not part of a routine rollback.

## The CI check

`.github/workflows/ci.yml` runs `npm run check:migrations` on every push and
pull request. It diffs this directory from the merge base of the event's base
commit and the pushed commit, and fails on a modification, deletion, rename, or
type change of a file that already existed there. New files pass.

A new branch with no base commit (the first push, where GitHub reports an
all-zero "before" SHA) skips the diff; a pull request against `story-frame` is
always checked.

Run the same check locally:

```bash
cd storyframe
git fetch origin story-frame
npm run check:migrations -- --base origin/story-frame
```

If it fails, restore the original file and put the change in a new migration:

```bash
git checkout origin/story-frame -- supabase/migrations/<file>.sql
```

There is no bypass in the script: CI stays red until the file matches the base
and the fix is a new migration. An intentional exception needs an
owner-approved reason and a change to the check in the same pull request.
