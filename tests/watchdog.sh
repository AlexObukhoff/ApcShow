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
    healthy) printf 'STATUS   : BOOST ONLINE\nSTATFLAG : 0x0500000C\n' ;;
    battery) printf 'STATUS : ONBATT LOWBATT\nSTATFLAG : 0x05000050\n' ;;
    unsafe) printf 'STATUS : COMMLOST\nSTATFLAG : 0x05000150\n' ;;
    onbatt) printf 'STATFLAG : 0x05000110\nSTATUS : COMMLOST\n' ;;
    low) printf 'STATUS : \nSTATFLAG : 0x05000040\n' ;;
    shutdown) printf 'STATUS : COMMLOST\nSTATFLAG : 0x05000300\n' ;;
    stopping) echo 'STATUS : SHUTTING DOWN' ;;
    slave) echo 'STATUS : SLAVE_DOWN' ;;
    slavedown) echo 'STATUS : SLAVE SLAVEDOWN' ;;
    slavebit) printf 'STATUS : COMMLOST\nSTATFLAG : 0x05000900\n' ;;
    unknown) echo 'STATUS : UNKNOWN' ;;
    conflict) printf 'STATUS : ONLINE\nSTATFLAG : 0x05000108\n' ;;
    both) echo 'STATUS : ONLINE ONBATT' ;;
    textbattery) echo 'STATUS : COMMLOST ONBATT' ;;
    badmask) printf 'STATUS : COMMLOST\nSTATFLAG : invalid\n' ;;
    combined) printf 'STATUS : COMMLOST\nSTATFLAG : 0x05000108\n' ;;
    missing) echo 'STATFLAG : 0' ;;
    refused) exit 1 ;;
    transient)
        if [[ $(<calls) == xxx ]]; then echo 'STATUS : ONLINE'; else echo 'STATUS : COMMLOST'; fi ;;
    hung) [[ -s restarts ]] || exit 124; echo 'STATUS : ONLINE' ;;
    lost|empty|persistent)
        if [[ -s restarts && $scenario != persistent ]]; then echo 'STATUS : ONLINE'
        elif [[ $scenario == empty ]]; then printf 'STATUS   :  \t\r\n'
        else printf 'MODEL : APC\nSTATUS   : COMMLOST  \nSTATFLAG : 0x05000108\nEND APC : ...\n'; fi ;;
    *) exit 124 ;;
esac
SH
chmod +x bin/{systemctl,timeout}
export scenario
check() {
    local code=0
    scenario=$1
    : > calls
    : > restarts
    bash watchdog >log 2>&1 || code=$?
    if [[ $code != "$2" || $(<calls) != "$3" || $(<restarts) != "${4:-}" ]]; then
        echo "Failed: $scenario, exit $code, probes $(<calls), restarts $(<restarts)" >&2
        cat log >&2
        exit 1
    fi
}
echo '1000.12 0' > uptime
check healthy 0 x
check battery 0 x
for blocked in unsafe onbatt low shutdown stopping slave slavedown slavebit unknown badmask textbattery conflict both; do
    check "$blocked" 1 x
done
check missing 1 x
check refused 1 x
check transient 0 xxx
check stopped 0 ''
mkdir apcshow
check handoff 0 ''
rmdir apcshow
check changed 0 xxx
exec 8>apcshow-modbus.lock
flock -n 8
check locked 0 xxx
exec 8>&-
echo 401 > apcshow-watchdog.last
check combined 1 xxx
grep -q 'rate limited' log
echo 400 > apcshow-watchdog.last
check hung 0 xxxx restart
check lost 1 xxx
grep -q 'rate limited' log
echo '1600.12 0' > uptime
check lost 0 xxxx restart
grep -q COMMLOST log
echo '2200.12 0' > uptime
check empty 0 xxxx restart
grep -q 'empty STATUS' log
echo '2800.12 0' > uptime
check persistent 1 xxxx restart
echo '4000.12 0' > uptime
check persistent 1 x
check missing 1 x
for blocked in slavedown unknown stopping conflict both; do
    check "$blocked" 1 x
    check lost 1 x
done
check healthy 0 x
check failed 1 xxxx restart
check empty 1 x
