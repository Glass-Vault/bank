# A4: Home and send-money screens

> **Status: draft for David's approval.** Choices not already fixed by the D0.3 spec or the issue are marked **(proposed)** and listed again under "Open questions".

## Goal

The two customer screens a recruiter sees first: **Home**, with each account's balances, and **Send money**, a form, review, confirm and result flow that can never pay twice, whatever the user or the network does. Built against the mock API (D0.3) until A3 lands, then pointed at the real one by configuration only.

Built with Claude Code (not core code). David reviews every file and can explain it.

## Issue

[#11](https://github.com/Glass-Vault/bank/issues/11). Blocked by #3 (D0.3) and #18 (C5, the design system and app shell). Works against the mock API until A3 (#10). Part of the week 1 specs, #5 (D0.5). Unblocks #19 (C6, the end-to-end test).

## Scope

**In A4:** Home; Send money (form, review, confirm, result); one idempotency key per payment attempt, kept across retries and page reloads; double-submit protection; automatic retry after a dropped connection; polling a pending transfer; loading, empty and error states.

**Not in A4:** step-up approval for large payments (A10); history (B4); the card screen (A8); login (C5 supplies it).

## API

The screens use only `@glass-vault/api-client` (D0.3): `listAccounts`, `createTransfer` and `getTransfer`, with its `newIdempotencyKey()`, `isProblem()` and `formatMoney()`.

### Where the code lives (proposed)

`web/customer/src/routes/payments/` for David's screens, with `HomePage`, `SendMoneyPage` and a `useSendMoney` hook that holds the whole payment-attempt logic, so it can be tested without rendering. Shared components come from Cristi's design system (C5). Until C5 lands, plain components with the same props, swapped when it does.

### Home

- One card per account from `listAccounts`, ordered by ID: **available** (large), **reserved** ("on hold") and **booked**, all formatted with `formatMoney`.
- An overdraft limit, when there is one, shows as "Overdraft up to X", and a negative available balance is shown in the warning colour.
- A "Send money" button on each account opens Send money with that account as `from`.
- **States:** loading (skeleton cards); empty ("You have no accounts yet"); error (the problem's `title`, with a "Try again" button); 401 sends the user to login (C5).
- After a payment finishes, Home refetches `listAccounts`, so the new balances show.

### Send money

Four steps on one route, held in the `useSendMoney` hook:

1. **Form:** `from` (preselected), `to` (an account ID, `acc-<n>`), `amount`.
   - The amount is typed as a decimal string and converted to minor units by **string parsing, never floating-point (proposed):** at most two decimals, greater than 0, at most 2^53 − 1 minor units. `"12.5"` becomes 1250, and `"0.001"`, `"-1"`, `"1e3"` and `"abc"` are refused.
   - `to` must match `^acc-[0-9]+$` and differ from `from`.
   - Field errors show inline, and "Review" stays disabled until the form is valid.
2. **Review:** shows from, to and the formatted amount. **The idempotency key is created here,** with `newIdempotencyKey()`, once per attempt. Going back to edit the form discards it; the next review creates a new one, because a changed request must never reuse a key (that would be a 409).
3. **Confirm:** "Send" posts `createTransfer` with the attempt's key. While a request is in flight the button is disabled and shows a spinner, and further clicks, Enter presses and form submits are ignored.
4. **Result:**
   - `COMPLETED`: "Sent", with the amount and recipient.
   - `REJECTED`: a plain-language message per `reason` (see "Messages"), and a "Change payment" button that goes back to the form with the values kept, which starts a new attempt.
   - `PENDING`: "On its way". The screen polls `getTransfer` every 2 seconds **(proposed)** until `COMPLETED` or `CANCELLED`, then shows that result. Pending only happens from A5, but the mock's `pending` example lets the screen be built now.
   - `CANCELLED`: "Returned to your account", with the reason.
   - "Send another payment" starts a fresh attempt with an empty form.

### Retries and dropped connections

The rule: **the key belongs to the attempt, not to the request.** Every retry of an attempt sends the same key, so the engine applies it at most once and answers every retry with the recorded outcome (DR-004).

| What happens on `createTransfer` | What the screen does |
| --- | --- |
| A network error (no response at all), 503 `SHARD_UNAVAILABLE` or 504 `TIMEOUT` | Retries automatically with **the same key**, up to 3 times with backoff of 1, 2 and 4 seconds **(proposed)**, showing "Still sending...". If all fail, it shows "We couldn't confirm your payment yet" with a "Check again" button that retries with the same key. It never says the payment failed, because the outcome is unknown. |
| 400 `VALIDATION_FAILED` | Back to the form with the field errors. A bug if the form validated, so it is logged. |
| 409 `IDEMPOTENCY_CONFLICT` | A bug in the screen (the key was reused for a different request). Shows a generic error and starts a new attempt only when the user edits and reviews again. |
| 401 | Login (C5), then back to the review step with the same key. |
| 201 | The result step, from the returned `status`. |

**Page reloads (proposed):** from the moment the key is created until a final result is shown, the attempt (`key`, `from`, `to`, `amount`) is kept in `sessionStorage`. Reloading the page during review, sending or pending resumes the same attempt: it calls `getTransfer` with the key, shows the result if one is recorded, and otherwise offers "Send" again with the same key. It is cleared on a final result or on "Send another payment".

### Messages

| `reason` | Shown to the user |
| --- | --- |
| `INSUFFICIENT_FUNDS` | "You don't have enough available money for this payment." |
| `UNKNOWN_ACCOUNT` | "We couldn't find that account. Check the account number." |
| any other or unknown | "This payment couldn't be made." (with the code in small text) |

Unknown statuses and reasons never crash the screen (D0.3's additive rule).

## Events

None. The screens read the API only.

## Invariants touched

- **2, exactly once,** from the client side: one key per attempt, reused on every retry and across reloads, and a new key only for a new or changed request.
- **4, every transfer resolves:** the screen only moves forward, from `PENDING` to a final status.
- Money is always integer minor units in the code; only `formatMoney` turns it into text.

## Acceptance tests

**From the issue:**

1. **Cristi's end-to-end test (C6) passes:** log in, see the balances, send money, see the result.
2. **A double click sends one payment:** in a Vitest and Testing Library test with `fetch` stubbed and slowed down, clicking "Send" twice (and pressing Enter) produces exactly one `POST`.
3. **A dropped connection plus retry sends one payment:** the first `fetch` rejects with a network error and the second returns 201. Exactly two `POST`s are made, both with the same `Idempotency-Key`, and the screen shows one completed payment.

**Also:**

4. A 504 followed by 201 on the retry: the same key is sent twice, and the result is shown once.
5. Three failures in a row: "We couldn't confirm your payment yet"; "Check again" sends the same key again.
6. Back to the form, change the amount, review again: the next `POST` has a **new** key.
7. Reloading during "Still sending..." resumes with the same key and shows the recorded result.
8. `REJECTED` with `INSUFFICIENT_FUNDS` shows the right message, and "Change payment" keeps the values.
9. `PENDING` polls `getTransfer` until `COMPLETED`, then stops polling.
10. Amount parsing: a table test of valid and invalid strings, including `"12.5"` → 1250, `"0.10"` → 10, `"90071992547409.91"` → 9007199254740991, and `"0.001"`, `"1,5"`, `"-1"` and `""` refused.
11. Home: loading, empty and error states, and the balances of the mock's `default` example formatted correctly.
12. **Manual:** against the real API (A3), a payment from `acc-1` to `acc-3` changes both Homes by the amount.

## Open questions

For David:

1. **Route folder and the hook:** `web/customer/src/routes/payments/` with a `useSendMoney` hook.
2. **Amount parsing by string,** never floating-point.
3. **Automatic retries:** 3 attempts with 1, 2 and 4 second backoff before asking the user.
4. **Keeping the attempt in `sessionStorage`** so a reload never creates a second key.
5. **Polling a pending transfer** every 2 seconds.

For the others:

6. **(Cristi, C5)** The design system components and the shell's route layout that A4 plugs into, and how login hands back to the review step.
7. **(Cristi, C6)** Which selectors the end-to-end test relies on (for example `data-testid` on "Send" and on the result), so A4 provides them.
