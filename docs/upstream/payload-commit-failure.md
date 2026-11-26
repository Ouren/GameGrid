# Upstream bug report: a failed COMMIT is reported as success

**Status: not filed.** For the owner to file at <https://github.com/payloadcms/payload/issues>. The text below the line is the report. Our workaround is `reportFailedCommits` in `src/lib/singleWriter.ts`, pinned by `tests/int/commit-failure-pin.int.spec.ts`; remove both once an upgrade fixes this.

---

## `commitTransaction` resolves when COMMIT fails, so writes are silently lost (drizzle adapters)

**Versions seen:** `payload`, `@payloadcms/drizzle` and `@payloadcms/db-sqlite` 3.94.1, `drizzle-orm` 0.45.2, `@libsql/client` 0.14.0. Reproduced on SQLite on Windows. The code involved is in `@payloadcms/drizzle`, so the other drizzle adapters may be affected too (not tested).

### What happens
If COMMIT fails (disk full, I/O error, busy, a deferred constraint), the transaction is rolled back but:
- `payload.create` resolves with a document and an ID, and nothing is stored. `update` and `delete` also report success.
- `payload.db.commitTransaction()` resolves.
- A migration is logged as `Migrated:`, nothing of it (nor its `payload_migrations` row) is stored, and **the next migration runs on top of it**.

### Why
`packages/drizzle/src/transactions/beginTransaction.ts`:

```ts
const done = this.drizzle.transaction(async (tx) => { /* waits for resolve() or reject() */ }, options)
  .catch((err) => {
    // Connection failed before callback ran - reject instead of hanging forever
    transactionFailed(err)
  })
```

`resolve()` returns `done`. By commit time the promise behind `transactionFailed` has already settled, so calling it does nothing, the `.catch` turns the rejection into a success, and `done` can never reject. The `try/catch` in `commitTransaction.ts` therefore never runs.

Separately, `migrate.ts` logs `Migrated:` before `commitTransaction`.

### Reproduce
With the SQLite adapter, using any collection (here `things`, with a text `name`):

```ts
const db = payload.db.drizzle
await db.run(sql`CREATE TABLE parent (id INTEGER PRIMARY KEY)`)
await db.run(sql`CREATE TABLE child (p INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)`)
// The violation is only found at COMMIT.
await db.run(sql.raw(`CREATE TRIGGER boom AFTER INSERT ON things BEGIN INSERT INTO child VALUES (1); END`))

const doc = await payload.create({ collection: 'things', data: { name: 'lost' } }) // resolves
await payload.findByID({ collection: 'things', id: doc.id }) // Not Found
```

### Expected
`commitTransaction` rejects with the COMMIT error, the operation rejects, and a migration stops without logging success.

### Suggested fix
Keep the rejection of `drizzle.transaction()` when it happens after the callback has finished, and have `commitTransaction` throw it. Only use `transactionFailed` for failures before the callback runs. Log `Migrated:` after the commit.

---

## A second report, for libsql (not Payload)

**Status: not filed.** For <https://github.com/tursodatabase/libsql-js/issues>.

**Version:** `libsql` 0.4.7 (via `@libsql/client` 0.14.0), Windows, WAL mode.

A `COMMIT` run as a prepared statement that fails (`db.prepare('COMMIT').run()`) seems to be left un-reset, even after `ROLLBACK` and a forced garbage collection. `inTransaction` is `false`, but as soon as **another connection** writes, every later `BEGIN IMMEDIATE` on this connection fails with `SQLITE_BUSY_SNAPSHOT`, and its reads show the old snapshot. `db.exec('COMMIT')` does not have the problem. Failed statements other than COMMIT recovered in our trials. (That the statement is left un-reset is our inference from this behaviour; we did not read the native code.)

```js
const w = new Database(file) // WAL, with: child.p REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED
const other = new Database(file)
w.prepare('BEGIN IMMEDIATE').run([])
w.prepare('INSERT INTO child VALUES (1)').run([])
try { w.prepare('COMMIT').run([]) } catch {}      // SQLITE_CONSTRAINT_FOREIGNKEY
try { w.prepare('ROLLBACK').run([]) } catch {}
other.prepare('INSERT INTO o VALUES (1)').run([])
w.prepare('BEGIN IMMEDIATE').run([])              // SQLITE_BUSY_SNAPSHOT, every time from now on
```

In `@libsql/client` the same pattern is used by `batch()` and by `Sqlite3Transaction.commit()`.
