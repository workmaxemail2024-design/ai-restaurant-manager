#!/bin/bash
# Additive, isolated timer. Does not change the checkout, existing timers or posted books.
set -euo pipefail
umask 077
cd "$HOME/ai-restaurant-manager/services/captiva-connector"
export PYTHONPATH="$PWD:$HOME/.local/share/restaurantai/owner-payments"
units="$HOME/.config/systemd/user"
dest="$HOME/.local/share/restaurantai/recheck"
mkdir -p "$units" "$dest"
temp=$(mktemp -d "$dest/.setup.XXXXXXXX")
trap 'rm -f "$temp/recheck.py" "$temp/captiva-recheck.service" "$temp/captiva-recheck.timer"; rmdir "$temp"' EXIT
cat > "$temp/recheck.py" <<'PY'
"""Re-read historical final journals. Only --stage saves unverified evidence."""
import sys
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo
from unittest.mock import patch
import staging
import sender
import owner_payments as owner
from connector import load_credentials

STORES = ('01584','02137','02136')

def dates(today):
    # The existing staging timer owns yesterday. Revisit recent dates and
    # stagger older dates by absolute date so each is rechecked every 42 days.
    for age in range(2, 367):
        day = today - timedelta(days=age)
        if day < date(2026,1,1):
            break
        if age <= 14 or age in (21,30,60,90) or day.toordinal()%42 == today.toordinal()%42:
            yield day.isoformat()

def check(creds,store,day,write):
    journal = staging.get_final_journal(creds,store,day)
    filename,root,coverage = journal
    if coverage == 'dashboard_only':
        return 'no final journal'
    if coverage != 'complete' or root is None:
        raise ValueError('Ambiguous journal')
    # Single-threaded. Both signed documents must use the exact same journal.
    with patch.object(staging,'get_final_journal',return_value=journal):
        env = staging.build_envelope(creds,store,day)
    snap = env['snapshot']
    if (not env.get('safe_to_stage') or env.get('issues') or
        snap.get('journal_coverage')!='complete' or snap.get('store_id')!=store or
        snap.get('trading_date')!=day or snap.get('journal_filename')!=filename):
        raise ValueError('Review required')
    doc = owner.evidence(store,day,filename,root)
    if len(owner.canonical_json(doc))>1048576:
        raise ValueError('Evidence too large')
    if not write:
        reply = sender.deliver(env, mode='preview')
        if reply.get('revenue_changed') is not False or reply.get('status')!='validated_no_database_writes':
            raise RuntimeError('Preview rejected')
        return 'validated'
    result = sender.deliver(env,mode='stage')['result']
    if result.get('revenue_changed') is not False or result.get('status') not in ('staged','already_staged'):
        raise RuntimeError('Stage rejected')
    if owner.send(doc,'preview')!='validated':
        raise ValueError('Payment mismatch')
    saved = owner.send(doc,'stage')
    if saved not in ('saved','unchanged'):
        raise RuntimeError('Payment conflict')
    return saved

def main(args):
    if args not in (['--pilot'],['--stage']):
        raise ValueError('Choose --pilot or --stage')
    creds=load_credentials()
    if args==['--pilot']:
        # No writes. Verify access to a closed day with known late activity.
        status=check(creds,'01584','2026-09-14',False)
        print('Read-only staging check:',status,flush=True)
        return int(status!='validated')
    counts={}
    for day in dates(datetime.now(ZoneInfo('Europe/Dublin')).date()):
        for store in STORES:
            try:
                status=check(creds,store,day,True)
            except Exception as exc:
                status='failed'
                print(store, day, 'review required', type(exc).__name__,flush=True)
            else:
                print(store,day,status,flush=True)
            counts[status]=counts.get(status,0)+1
            time.sleep(2)
    print('Historical recheck:',counts,flush=True)
    return int(bool(counts.get('failed')) or not (counts.get('saved') or counts.get('unchanged')))

if __name__=='__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as exc:
        print('Stopped:',type(exc).__name__,flush=True)
        sys.exit(1)
PY
cat > "$temp/captiva-recheck.service" <<'UNIT'
[Unit]
Description=RestaurantAI historical Captiva evidence checks
[Service]
Type=oneshot
WorkingDirectory=%h/ai-restaurant-manager/services/captiva-connector
Environment=PYTHONPATH=%h/ai-restaurant-manager/services/captiva-connector:%h/.local/share/restaurantai/owner-payments
ExecStart=/usr/bin/python3 -B %h/.local/share/restaurantai/recheck/recheck.py --stage
NoNewPrivileges=yes
TimeoutStartSec=90min
UMask=0077
UNIT
cat > "$temp/captiva-recheck.timer" <<'UNIT'
[Unit]
Description=Recheck late Captiva activity after routine imports
[Timer]
OnCalendar=*-*-* 08:15:00 Europe/Dublin
Persistent=true
[Install]
WantedBy=timers.target
UNIT
/usr/bin/python3 -B "$temp/recheck.py" --pilot
install -m 600 "$temp/recheck.py" "$dest/"
install -m 600 "$temp/captiva-recheck.service" "$temp/captiva-recheck.timer" "$units/"
systemctl --user daemon-reload
systemctl --user enable --now captiva-recheck.timer
systemctl --user list-timers captiva-recheck.timer --no-pager
systemctl --user start --no-block captiva-recheck.service
echo "Historical check requested. To check progress run: systemctl --user status captiva-recheck.service --no-pager"
