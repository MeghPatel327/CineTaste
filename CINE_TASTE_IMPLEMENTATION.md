# CineTaste local implementation report

## Movie Details

The Movie Details Modal previously read `site.url` while the configured records supplied `search_url`. Browser anchors rendered without an `href`. The modal also rendered the configured sites twice. It now uses the existing `{q}` and `{query}` substitution with the current title and accepts only HTTP or HTTPS destinations without embedded credentials. Enabled destinations and the saved personal link appear once beneath Your Review. The same block appears after the action controls for a title without a review or library entry. Links open in a new tab by mouse or keyboard and have hover and focus states.

Cancel and successful Update previously set an exit flag and waited for a form animation event. The form had no exit animation class and the event did not fire. Cancel now clears the draft and immediately restores saved values without a write. Update validates through the authenticated PATCH route and applies its returned row to the modal, detail cache, and AppStore. Uncertain responses trigger a read-back. An unresolved result keeps the draft and original idempotency identity. Chat changes update the saved values behind an active draft.

## Chat execution and feedback

The previous loop stopped at five model steps or eight tool calls. The parser also silently discarded calls beyond six in a batch. The model could emit a zero-budget refusal even when a fresh server turn had tools. The new loop has no fixed logical step, call, title, or batch-count cap. It corrects a false budget refusal and stops on repeated ineffective results or repeated provider failures.

A signed task identity is issued before writes. The checkpoint stores the authenticated owner, original request, ordered tool plan, operation IDs, applied results, pending calls, confirmation and cancellation state. The server processes calls in order and instructs the model to plan dependent calls after verification. It validates each call against its registered tool schema. Preparation and execution accept only the existing authenticated read and write tools. Signed, user-bound receipts authenticate historical writes supplied by the browser.

The browser automatically requests another execution window with the same task key. It reuses that identity on transport errors and offers Retry against the same checkpoint after refresh. Reopening a browser is required to resume work after it disconnects. The serverless route has a 60-second limit, the browser allows 55 seconds per request, the durable agent loop targets a 38-second working window, and a model call can take up to 28 seconds. Each database operation has a bounded request window. Provider retries back off after 429s, timeouts, and temporary 5xx responses.

Confirmation pauses the ordered path and binds the signed token to the exact stored action. The server checks current target state before execution. Persistent reservations gate confirmations and cache their results for replay. A task cancellation blocks new calls when the worker next checks persistent state. An in-flight mutation may finish and its outcome stays in the checkpoint when the worker can save it. Completed writes remain applied. If a write is uncertain and the server cannot replay a verified result, the task stops before dependent work so the affected state can be checked.

Mutation identities use the task and operation position. Saved operations and Baserow reservations prevent replaying completed writes after a lost checkpoint or response. Progress counts come from recorded operations. The UI keys assistant messages and action events by their stable IDs and suppresses identical summaries already in the reply. Requested reports expose an expandable operation ledger with expected arguments, recorded outcomes, and status. A PASS status means that the tool returned a verified result. A read can return an empty result and still successfully verify absence.

The existing nine read and eleven write tools, complete library and queue pagination, recommendation scoring, status and review access, screen context, and compound and multi-title operations remain in use. Baserow is still non-transactional. The shared queue service serializes website and chat queue-affecting writes using a unique reservation, repairs ranks before changes, and attempts repair after a partial failure. A subsequent queue mutation can recover after a dead worker’s reservation ages out. The repair restores contiguous ranks from the stored rows. An interrupted reorder can leave a different relative order than the original requested order.

## Temporary storage and deployment prerequisites

Create one separate Baserow table in database `486543` for temporary chat tasks. The production schema was left untouched.

| Field | Type |
| --- | --- |
| `task_hash` | Single line text with a unique constraint |
| `user_id` | Integer number |
| `cancelled` | Boolean |
| `expires_at` | Date field with time enabled |
| `checkpoint` | Long text |

Grant the existing server database token read, create, update, and delete on that table. Set `BASEROW_CHAT_TASKS_TABLE_ID` to the new table ID. With the table unavailable, chat can answer read-only questions and refuses new protected writes. The table holds one checkpoint per started chat task for up to 24 hours of logical lifetime. Existing `idempotency_keys` table `1376231` holds mutation receipts or short-lived reservations. Its unique `key_hash` remains required. Each record’s expiry is exactly 24 hours after its original creation. Verified receipts can be replayed during that lifetime. Retries never extend the lifetime. The existing `AUTH_SECRET` must be a private production secret. A separate private `CRON_SECRET` authorizes scheduled cleanup.

The checked-in Vercel cron runs daily at 00:00 UTC (05:30 IST). Hobby schedules run within the configured hour, so without app traffic physical removal generally happens at the next successful sweep, up to roughly 25 hours after logical expiry if consecutive sweeps run normally. Opportunistic cleanup also runs after authenticated action-key requests, throttled to at most once per warm instance per 30 minutes with a shared reservation preventing overlapping sweeps. It completes server-side filtered pagination, checks exact timestamps, and deletes batches of 50. The date filter includes all statuses so abandoned records cannot live indefinitely. Signed task, mutation, and confirmation credentials expire before deleted rows could make old requests executable again. Failed sweeps leave expired records eligible for the next successful run. Outages can extend physical retention. Scheduled cleanup works without traffic once deployed.

For example, 30 updates normally leave 30 mutation receipts and one task row during the retention period. Deletion confirmation adds a gate receipt and the deletion receipt. Queue and task reservations are removed after successful release. Abandoned reservations may temporarily add rows. The practical upper bound depends on traffic, Baserow quota, and the time since the last successful sweep. Baserow quota and provider context size remain infrastructure constraints.

Baserow pagination keeps the HTTP-to-HTTPS upgrade for the configured host, rejects unexpected origins, authenticated URLs, route changes, and pagination cycles, and disables redirects before sending credentials.

Sources were checked against the [Vercel Hobby cron schedule](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing), [Vercel cron authorization](https://vercel.com/kb/guide/ship-a-express-app-on-vercel), [Baserow date filter documentation](https://baserow.io/user-docs/filters-in-baserow), and [Baserow batch deletion documentation](https://baserow.io/blog/delete-rows-bulk-baserow-api).

## Verification

- `npm test` passed with 115 tests. The suite preserves regression coverage and adds disposable ordered and 30-title scenarios, simulated request deadlines, a lost post-write checkpoint, provider rate limiting, cancellation, false budget refusal, signed history integrity, automatic cleanup invocation, pagination, expiry, and partial cleanup recovery.
- `npx tsc --noEmit` passed.
- ESLint on changed application files passed with four existing image optimization warnings in Movie Details.
- `npm run build` passed on Next.js 16.2.10. Next.js reports the existing middleware deprecation.
- Local production smoke requests returned 200 for the home and login pages, 307 for unauthenticated library access, and 401 for unauthorized chat, action-key and cleanup requests.
- Microsoft Edge verified configured links by keyboard and mouse, one Where to Watch block, failed updates preserving the draft, Cancel restoring saved values, Update returning to read-only and remaining visible after browser refresh, and chatbot-driven details synchronization without overwriting a draft. Chat continuation through confirmation was exercised with mocked browser API responses.
- Read-only live Gemini returned an expected completion. Live Baserow returned HTTP 200 for the cleanup date filter. Page-two behavior was verified with fixtures because the live read did not provide a second filtered page. Public production returned HTTP 200. No screenshot was attached and the public response did not identify the deployed Git revision.
- Live Vercel cron execution, an authenticated deployed modal, production queue mutations, and live end-to-end Gemini execution of the large or ordered mutation tasks remain unverified. The tests model the provider’s tool plan. Free-form plans still depend on the provider interpreting the request, and uncertain writes without reliable replay need reconciliation against the database.

### Files

- Modal and client task flow. `MovieDetailsModal.tsx`, `CineTasteChatbot.tsx`, `watchLinks.ts`, `idempotencyClient.ts`.
- Chat orchestration and verification. `agentOrchestrator.ts`, `chatTaskService.ts`, `chatTurnHelpers.ts`, `chatFormatter.ts`, `confirmationStore.ts`, `mutationHistory.ts`, `toolRegistry.ts`, `toolTypes.ts`, and the chat route.
- Storage and queue changes. `baserow.ts`, `actionKey.ts`, `temporaryStorageCleanup.ts`, `idempotency.ts`, `idempotencyUtils.ts`, `movieService.ts`, `queueService.ts`, `adminService.ts`, the movie and queue mutation routes, the action-key route, and the cleanup route.
- Configuration and validation. `.env.example`, `env.ts`, `vercel.json`, `package.json`, `tests/remainingFixes.test.mjs`, `tests/movieDetails.browser.mjs`, and existing agent, idempotency, and queue regression fixtures.

### Manual acceptance on a disposable account

1. Verify an existing title’s review, personal watch link and enabled configured links. Check both keyboard and mouse activation and confirm the original modal remains open.
2. Cancel a draft, reopen Edit, and verify the saved inputs. Save a rating and review, refresh, and verify both persisted. Test a rejected save and retry with the draft intact.
3. Ask for the ordered disposable scenario. Check verified intermediate ratings 8 and 9, the review, explicit deletion confirmation, post-deletion absence, new library ID on re-add, duplicate prevention, and actual pending queue position.
4. Ask to update 30 disposable titles and request a report. Check automatic continuation, one displayed outcome per operation, and every saved row. Verify a canceled task retains completed work while pending operations remain unapplied.
5. Verify the scheduled production cleanup is registered after deployment. Use disposable expired receipts and tasks, then check that future receipts remain and expired action identities are rejected.
