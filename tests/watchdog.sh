#!/bin/bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sed -e 's|^export PATH=.*|export PATH="$PWD/bin"|' -e 's|/run/apcshow|./apcshow|g' \
    -e 's|/proc/uptime|uptime|' systemd/apcshow-watchdog > "$tmp/watchdog"
cd "$tmp"
! grep -E '/etc/|/run/|/usr/' watchdog || exit 1
mkdir bin
ln -s /usr/bin/true bin/sleep
ln -s /usr/bin/flock bin/flock
cat > bin/systemctl <<'SH'
#!/bin/bash
case "$*" in
    "is-active --quiet apcupsd.service") [[ $scenario != stopped ]] ;;
    "show --property=InvocationID --value apcupsd.service")
        if [[ $scenario == changed && -s calls ]]; then echo new; else echo old; fi ;;
    "--job-mode=fail try-restart apcupsd.service") echo restart >> restarts ;;
    *) exit 2 ;;
esac
SH
cat > bin/timeout <<'SH'
#!/bin/bash
[[ "$*" == "5 apcaccess status 127.0.0.1:3551" ]] || exit 2
echo -n x >> calls
case $scenario in
    healthy) exit 0 ;;
    refused) exit 1 ;;
    transient) [[ $(<calls) != xxx ]] || exit 0 ;;
    hung) [[ ! -s restarts ]] || exit 0 ;;
esac
exit 124
SH
chmod +x bin/{systemctl,timeout}
echo '1000.12 0' > uptime
export scenario
for scenario in healthy stopped handoff refused transient changed locked hung cooldown failed; do
    : > calls
    : > restarts
    if [[ $scenario == handoff ]]; then mkdir apcshow; fi
    if [[ $scenario == locked ]]; then exec 8>apcshow-modbus.lock; flock -n 8; fi
    if [[ $scenario == failed ]]; then echo '1600.12 0' > uptime; fi
    code=0
    bash watchdog >log 2>&1 || code=$?
    case $scenario in
        stopped|handoff) [[ ! -s calls ]] ;;
        healthy|refused) [[ $(<calls) == x ]] ;;
        transient|changed|locked|cooldown) [[ $(<calls) == xxx ]] ;;
        hung|failed) [[ $(<calls) == xxxx ]] ;;
    esac
    case $scenario in
        hung|failed) [[ $(<restarts) == restart ]] ;;
        *) [[ ! -s restarts ]] ;;
    esac
    case $scenario in
        refused|cooldown|failed) [[ $code == 1 ]] ;;
        *) [[ $code == 0 ]] ;;
    esac
    exec 8>&-
    [[ ! -d apcshow ]] || rmdir apcshow
done
