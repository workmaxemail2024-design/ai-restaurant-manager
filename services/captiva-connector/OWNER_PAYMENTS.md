# Owner payment evidence

Run from the existing Oracle connector directory with its existing private sender settings. Deploy pos-owner-payments with gateway JWT verification off only when its timestamped HMAC verifier is in place. Apply the owner_payment_evidence migration once. The endpoint accepts signed preview and stage messages. Neither touches official revenue or review decisions.

## Operator checks

* Run python3 -B owner_payments.py --pilot. All four reference days must validate before saving starts. A failed stage may leave some days saved. Repeating the pilot verifies them and returns unchanged for identical data.
* Optional user timer via bash install_owner_payments.sh from this checkout. It rechecks the pilot, copies a pinned script to the user's private application directory, then enables a persistent 07:15 Europe/Dublin timer. Check systemctl --user list-timers captiva-owner-payments.timer and loginctl show-user "$USER" -p Linger. The user manager must run while logged out.
* Check journalctl --user -u captiva-owner-payments.service for skipped dates. A missing journal returns a failed job after processing other days. A failed job does not undo successful days. This checks three prior trading days, not older revisions.
* To stop new runs use systemctl --user disable --now captiva-owner-payments.timer. This keeps all saved evidence.
* For older dates run python3 -B owner_payments.py --store STORE --start YYYY-MM-DD --end YYYY-MM-DD. Maximum 31 closed days. Review preview output. Add --stage to save validating days only. Use existing complete sources, one store at a time.
* A mismatch or snapshot conflict requires investigation. Compare latest source identity, counts and standard, refund and other totals. Never force overwrite. Missing data does not equal zero. A new source needs its own evidence.

## Reading evidence

Times are till-local, to the second. Missing or tied times do not establish sequence. Order keys are local to the source file. Each payment belongs to one order. Never sum payments after joining a payment to multiple events. No customer fields, card numbers or processor identifiers are collected. A till login identifies the account used. UNKNOWN means the history code did not match the supported format. Unclassified tenders remain unknown.

A refund-marked row alone cannot establish that cash was handed out. Compare the receipt, the journal and processor record, including reversals. Reconcile counted closing cash against opening float plus verified cash receipts and pay-ins less approved payouts, separately confirmed refunds and safe drops. Deduct each movement once. Reconcile bank credit separately to each labelled deposit bag, including only the drops in that bag and excluding retained float. Track credits posted later or combining several shifts.
