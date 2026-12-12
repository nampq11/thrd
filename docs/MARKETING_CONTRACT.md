# Marketing workspace contract (v1)

[Zod schemas and TypeScript types](../packages/thrd/src/types/marketing.ts) define the same
payloads for web, MCP and CLI. [The JSON fixture](fixtures/marketing-v1.json)
contains requests and their expected responses. Consumers can use the fixture
without a backend. The existing Threads command and tool contracts continue
to use their current schemas.

## Identity and access

- Workspace, account, campaign and draft IDs are opaque strings. Treat account
  IDs as internal identifiers and keep Meta's `threadsUserId` and
  `threadsPostId` as strings.
- The service assigns a stable `campaignCode` unique within its workspace and a
  `postCode` unique within its campaign. These codes are safe to use in tracking
  parameters and persist through editing and publication.
- Use the authenticated actor and server-side grants. An account grant applies
  only to its exact workspace and account, and requires workspace membership
  with `workspace.read`. Check the campaign, draft and account references against
  that same workspace and check the operation's permission on the account.
- A read-and-draft agent can receive `draft.read`, `draft.create` and
  `draft.edit` on a specific account. Assign `draft.approve`, `draft.schedule`,
  `post.publish` and `post.reply` separately. An authenticated worker uses an
  explicit `post.publish` grant on the scheduled account.

## Revisions and transitions

- Creating a draft starts `revision` and `contentRevision` at 1. Every
  successful mutation increments `revision` once. Clients pass the revision
  they read as `expectedRevision` on updates.
- A content edit replaces the content, increments `contentRevision`, clears
  approval, and returns the draft to `draft`. Editing an already scheduled
  draft cancels its schedule in the same atomic update. A published draft is
  immutable.
- Send the preview snapshot's `revision` as the approval request's
  `expectedRevision`. On success, the approval records that snapshot's
  `contentRevision`. Approval, scheduling and publishing preserve the content
  revision. A stale resource revision returns `REVISION_CONFLICT` with both
  revisions and leaves the draft intact.
- The happy path is `draft` → `approved` → `scheduled` → `published`.
  Schedule the current approved revision. Resolve local input using the named
  IANA zone, and send the UTC instant in `schedule.publishAt` along with that
  zone. Publish only the current scheduled revision when it is due. Store the
  Threads post ID, permalink, and publication timestamp on success.

## Reports

- `report.read` returns one attribution row per post plus `publishing` punctuality. A row's
  `publication` is `null` for a draft that was never scheduled. Otherwise it carries the latest
  job's `scheduledAt`, `timeZone` and `status`, Meta's `publishedAt` once published, and the latest
  history `reason`.
- A published post is on time when `publishedAt` is no more than five minutes after `scheduledAt`.
  `publishing.due` counts posts whose latest schedule has passed and was not canceled, and
  `publishing.onTime` is the subset published on time. Counts are returned instead of a ratio so
  an empty denominator stays distinguishable from zero.

## Retries and errors

Scope idempotency keys to actor, workspace, account and operation. After
authentication and authorization, an identical retry returns the original
result, even if the resource has since changed. A different request using
the same scoped key returns `IDEMPOTENCY_CONFLICT`. Check existing keys before
the revision precondition and record the result atomically with the mutation.

A successful mutation returns `{ "ok": true, "draft": ... }`. A failure
returns `{ "ok": false, "error": ... }`. Use `error.code` for branching and
`error.message` for display. The transport can map this shared result into
its own response mechanism.

Over MCP and CLI, every successful response that carries a `draft` also
carries `editUrl`, the draft's page in the web workspace where a signed-in
person reviews, edits, approves and schedules it. `draft.list` returns the
same links in `editUrls`, keyed by `draftId`. The server builds links from its
public origin for each response, so a replayed result never stores one.
