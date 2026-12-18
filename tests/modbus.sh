#!/bin/bash
set -euo pipefail

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sed -e 's|^export PATH=.*|export PATH="$PWD/bin"|' \
    -e 's|^conf=.*|conf=conf|' -e 's|/run/apcshow|./apcshow|g' \
    -e 's/\$EUID/0/' enable-modbus.sh > "$tmp/switch"
cd "$tmp"
! grep -E '/etc/|/run/|/usr/' switch || exit 1
mkdir bin
for cmd in flock grep awk cp mv sed timeout; do ln -s "$(command -v "$cmd")" "bin/$cmd"; done
ln -s /usr/bin/true bin/sleep
cat > bin/systemctl <<'SH'
#!/bin/bash
[[ "$*" == "restart apcupsd.service" ]] || exit 2
grep '^UPSTYPE ' conf >> restarts
[[ $scenario != failed ]] || grep -qx 'UPSTYPE usb' conf
SH
cat > bin/apcaccess <<'SH'
#!/bin/bash
echo 'STATUS   : BOOST ONLINE'
if grep -qx 'UPSTYPE usb' conf; then
    echo 'DRIVER   : USB UPS Driver'
    echo 'SERIALNO : TEST'
else
    echo 'DRIVER   : MODBUS UPS Driver'
    echo 'LINEV    : 208.8 Volts'
    echo 'LOADPCT  : 0.0 Percent'
    if [[ $scenario != missing ]]; then echo 'NOMPOWER : 700 Watts'; fi
    if [[ $scenario == wrong ]]; then echo 'SERIALNO : OTHER'; else echo 'SERIALNO : TEST'; fi
fi
SH
chmod +x bin/{systemctl,apcaccess}
printf 'UPSCABLE usb\nUPSTYPE usb\nDEVICE\n' > original
cp original conf
export scenario
for scenario in locked handoff failed missing wrong success; do
    : > restarts
    if [[ $scenario == locked ]]; then exec 8>apcshow-modbus.lock; flock -n 8; fi
    if [[ $scenario == handoff ]]; then mkdir apcshow; fi
    code=0
    bash switch >log 2>&1 || code=$?
    case $scenario in
        locked|handoff)
            [[ $code == 1 && ! -s restarts ]]
            grep -q 'обслуживание' log
            exec 8>&-
            [[ ! -d apcshow ]] || rmdir apcshow ;;
        success)
            [[ $code == 0 && $(<restarts) == 'UPSTYPE modbus' ]]
            cmp original conf.before-apcshow
            grep -qx 'UPSTYPE modbus' conf
            continue ;;
        *)
            [[ $code != 0 && $(<restarts) == $'UPSTYPE modbus\nUPSTYPE usb' ]]
            grep -q 'Связь по USB восстановлена' log ;;
    esac
    cmp original conf
    [[ ! -e conf.before-apcshow ]]
done
