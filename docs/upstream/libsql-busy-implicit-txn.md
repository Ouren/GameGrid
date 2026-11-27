# libsql: after a write refused as busy, later writes report success and are lost

Status: **already reported upstream, not fixed in a release** (checked 2026-11-26). Nothing has been
posted by GameGrid. Do not open a new issue; the owner can add the comment below.

## Where it is reported

- [libsql-js#245](https://github.com/tursodatabase/libsql-js/issues/245) (open): this bug. Reported
  there for 0.5.29 and, in earlier runs, 0.6.0-pre.43.
- [libsql-js#240](https://github.com/tursodatabase/libsql-js/issues/240) (open): a failed statement
  is not reset; a failed prepared `COMMIT` keeps its lock even after `close()`, until garbage
  collection. A comment says a refused `BEGIN IMMEDIATE` still fails on 0.6.0-pre.43.
- [libsql-js#228](https://github.com/tursodatabase/libsql-js/issues/228) (open): `close()` does not
  finalize prepared statements.
- [libsql-client-ts#352](https://github.com/tursodatabase/libsql-client-ts/issues/352) and
  [#361](https://github.com/tursodatabase/libsql-client-ts/issues/361) (open): the same through
  `@libsql/client`, including on 0.18.0.
- [libsql-js#237](https://github.com/tursodatabase/libsql-js/pull/237) "Reset a statement when run()
  fails" was closed without being merged; [#238](https://github.com/tursodatabase/libsql-js/pull/238)
  is open.

npm `latest` for `libsql` was 0.5.29. GameGrid ships 0.4.7 (through `@libsql/client` 0.14.0). Newer
versions were **not** installed or tested here; the statements about them are the reporters'. An
upgrade is therefore not a fix today.

## What GameGrid measured (libsql 0.4.7, Windows 11, WAL)

Another connection holds the write lock; the connection under test runs one statement and is refused
with `SQLITE_BUSY`; the lock is released.

| refused statement | next write on the same connection |
| --- | --- |
| prepared `INSERT` / `UPDATE`, with or without arguments or `RETURNING` | reports success, never committed, write lock kept |
| prepared `BEGIN IMMEDIATE` | the same |
| the same `INSERT` through `exec` | stored (not affected) |

After constraint violations and a syntax error (not busy), the next write was stored.

`inTransaction` stays `false`. None of these released the lock: `ROLLBACK` (through `exec` or
prepared; it says no transaction is active), `COMMIT`, `BEGIN` then `ROLLBACK`, forced garbage
collection. Closing the connection straight after the refusal did.

In the app: with the lock held by another process, one `payload.create` outside a transaction is
refused; the next reports success, no other connection sees it, and it is gone after a restart. The
app's own trigger is a write on the main connection while one of its transactions is open: the
driver blocks the thread that would `COMMIT`, so the 5 s busy wait can only end in refusal.

## What GameGrid does about it

1. `src/lib/singleWriter.ts`: writes on the main connection wait for the app's open transaction.
   Not with `GG_SINGLE_WRITER=off`.
2. `src/lib/recoveringClient.ts`: after any failed call except a constraint violation, the
   connection is replaced before anything else uses it. A transaction that loses its connection
   rejects every further statement and its commit.
3. `COMMIT` goes through `exec`, never a prepared statement.

Each replacement opens a native connection, which costs about 160 KB that this driver version does
not give back. `tests/int/busy-connection.int.spec.ts` covers the behaviour. When upgrading libsql,
rerun it **with the recovery removed** before deleting any of the above.

## Not covered

- Code that does not run the app's start-up (`onInit`) does not install these wrappers.
- The client's own `batch()` and `migrate()` end with a prepared `COMMIT`. Nothing in `src/` calls
  them, and a search of Payload's SQLite and drizzle adapters found no call either.
- The closed connection may stay in memory until garbage collection (libsql-js#228).
- With `GG_SINGLE_WRITER=off`, a statement that fails inside a transaction does not end it, and the
  connection that transaction took is not replaced.

## Draft comment for libsql-js#245

> Also reproduces with libsql 0.4.7 on Windows 11 (WAL). A refused prepared `BEGIN IMMEDIATE` does it
> too. After the refusal `inTransaction` is false, and ROLLBACK, COMMIT, BEGIN+ROLLBACK and forced
> GC did not release the lock; closing the connection immediately did. The same statement through
> `exec()` is not affected. Constraint and syntax errors did not trigger it.
