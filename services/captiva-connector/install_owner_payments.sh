#!/bin/bash
# Optional user timer. Invoke from the connector directory only after a successful pilot.
set -euo pipefail
umask 077
cd "$HOME/ai-restaurant-manager/services/captiva-connector"
rev=e08ff8bfed8f385335ea65413a92dad5d153aae1
units="$HOME/.config/systemd/user"
dest="$HOME/.local/share/restaurantai/owner-payments"
mkdir -p "$units" "$dest"
temp="$(mktemp -d "$dest/.setup.XXXXXXXX")"
trap 'rm -f "$temp/owner_payments.py" "$temp/nightly.py" "$temp/captiva-owner-payments.service" "$temp/captiva-owner-payments.timer"; rmdir "$temp"' EXIT
git show "$rev:services/captiva-connector/owner_payments.py" > "$temp/owner_payments.py"
export PYTHONPATH="$PWD"
python3 -B "$temp/owner_payments.py" --pilot
cat > "$temp/nightly.py" <<'PY'
from owner_payments import run,previous_trading_date
from datetime import date,timedelta
import sys
last=date.fromisoformat(previous_trading_date())
days=[(s,(last-timedelta(days=i)).isoformat()) for i in range(3) for s in ('01584','02137','02136')]
sys.exit(run(days,stage=True))
PY
cat > "$temp/captiva-owner-payments.service" <<'UNIT'
[Unit]
Description=Validate payment evidence for three closed Dublin trading dates
[Service]
Type=oneshot
WorkingDirectory=%h/ai-restaurant-manager/services/captiva-connector
Environment=PYTHONPATH=%h/ai-restaurant-manager/services/captiva-connector
ExecStart=/usr/bin/python3 -B %h/.local/share/restaurantai/owner-payments/nightly.py
NoNewPrivileges=yes
TimeoutStartSec=30min
UMask=0077
UNIT
cat > "$temp/captiva-owner-payments.timer" <<'UNIT'
[Unit]
Description=Owner payment checks after daily staging
[Timer]
OnCalendar=*-*-* 07:15:00 Europe/Dublin
Persistent=true
[Install]
WantedBy=timers.target
UNIT
install -m 600 "$temp/"*.py "$dest/"
install -m 600 "$temp/"*.service "$temp/"*.timer "$units/"
systemctl --user daemon-reload
systemctl --user enable --now captiva-owner-payments.timer
systemctl --user list-timers captiva-owner-payments.timer
