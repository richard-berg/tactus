# Native participation outbox

The [outbox contract](../../packages/domain/src/participation-outbox.ts) is the offline portion of the member RSVP, attendance and check-in flows in [ADR-030](../../docs/technical-design.md#adr-030-mobile-offline-accepted-2026-10-11). It runs without an Expo runtime or API credentials.

Keep one protected device partition per org and credential. Allocate an idempotency key once per command. Preserve the device timestamp, original payload and key on retry. A user edit is a new command. Never persist a bearer token with the queue. Sensitive attendance notes are online-only. The queue rejects them before storage. RSVP notes are personal. IDs, sources, values, keys and instants are directory fields.

Restore the partition with `participationQueue`. Drive one `replayParticipation` at a time and atomically remove only acknowledged keys. Retain concurrent additions. On an individual denial or transport failure, keep the failed command and its successors in their original partition. An account change or confirmed loss of org access returns `discard` without queue data. On sign-out erase all local caches and outboxes across orgs. On org revocation erase that org’s data. Serialize these erasures with queue updates and recheck the current session before persisting results, including late responses. A superseded acknowledgment requires a fresh authorized read to show the winning value. No acknowledgment or diagnostic includes notes.

The future adapter must check the current session on every dispatch and send the stable key as `Idempotency-Key`. The server must enforce the key's replay window, clamp device times against its trusted offline interval, check current permissions and scope kiosk devices to the paired org's check-ins. Only the server applies the existing RSVP and attendance conflict rules. A queued write cannot authorize a policy override.

Persistent storage, transport, the Expo screens and store distribution remain separate. The [synthetic tests](../../packages/domain/src/participation-outbox.test.ts) exercise command validation, retries, duplicate keys, account switching and conflict feedback without a live device.
