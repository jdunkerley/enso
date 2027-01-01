# std-bits/database-test-suite

Java helpers for `Standard.Database_Test_Suite`, packaged as its `polyglot/java`
jar. Depends on `std-table` and the polyglot API only, as `provided`; no
third-party jars.

- `ExplodingStorage` — a column storage that throws `ExplodingStoragePayload` at
  a given index, so `Upload_Spec` can make an upload fail half-way.
- `GuestInterrupt` — runs an action as a guest task and interrupts it through
  the engine's `ThreadManager`, as the IDE's interrupt and a timed-out
  evaluation do. `Panic.catch` does not see such an interrupt.
- `InterruptingConnection` — makes an open connection interrupt the Enso code
  right after a chosen statement, for `Transaction_Spec`.

The last two reach the engine and `AuditedConnection.underlying` by reflection:
renaming `getThreadManager`, `runAsTask`, `interruptThreads`, `isInterrupted` or
that field breaks them at run time only.
