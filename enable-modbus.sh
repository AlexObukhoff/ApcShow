#!/bin/bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin
conf=/etc/apcupsd/apcupsd.conf
backup=$conf.before-apcshow
exec 9>/run/apcshow-modbus.lock
# RuntimeDirectory spans the handoff from apctest to ExecStopPost.
if ! flock -n 9 || [[ -d /run/apcshow ]]; then
    echo "Уже выполняется обслуживание ИБП" >&2
    exit 1
fi
if [[ $EUID != 0 || -e $backup || -L $backup ]] ||
   ! grep -qx 'UPSCABLE usb' "$conf" || ! grep -qx 'UPSTYPE usb' "$conf" ||
   ! grep -qx 'DEVICE' "$conf"; then
    echo "Нужны root, исходная конфигурация USB и отсутствие $backup" >&2
    exit 1
fi
read_status() { timeout 4 apcaccess status 127.0.0.1:3551; }
show_status() { grep -E '^(DRIVER|STATUS|LINEV|LOADPCT|NOMPOWER|BCHARGE|BATTV) ' <<<"$1" || true; }
online() {
    grep -Eq '^STATUS +: +((BOOST|TRIM) +ONLINE|ONLINE( +(BOOST|TRIM))?) *$' <<<"$1"
}
before=$(read_status)
online "$before" || { echo 'ИБП должен быть в режиме ONLINE' >&2; exit 1; }
serial=$(awk '/^SERIALNO /{print $3}' <<<"$before")
[[ -n $serial ]] || { echo 'Нет серийного номера ИБП' >&2; exit 1; }
cp -a "$conf" "$backup"
rollback() {
    echo 'Возвращаю USB.' >&2
    mv -f "$backup" "$conf"
    systemctl restart apcupsd.service
    for attempt in {1..5}; do
        sleep 2
        restored=$(read_status) || continue
        if online "$restored" && grep -q '^DRIVER .*USB UPS Driver' <<<"$restored" &&
           [[ $(awk '/^SERIALNO /{print $3}' <<<"$restored") == "$serial" ]]; then
            echo 'Связь по USB восстановлена.' >&2
            show_status "$restored" >&2
            return
        fi
    done
    echo 'Не удалось подтвердить ONLINE по USB. Проверьте apcaccess и журнал apcupsd.' >&2
    show_status "${restored:-}" >&2
}
trap rollback EXIT
trap 'exit 1' INT TERM HUP
sed -i 's/^UPSTYPE usb$/UPSTYPE modbus/' "$conf"
systemctl restart apcupsd.service
for i in {1..10}; do
    sleep 2
    current=$(read_status) || continue
    last=$current
    online "$current" || continue
    if awk -v sn="$serial" '
        /^SERIALNO / {same=($3==sn)}
        /^DRIVER / {modbus=($3=="MODBUS")}
        /^LINEV / {line=($3+0>0)}
        /^LOADPCT / {load=($3 ~ /^[0-9]+([.][0-9]+)?$/)}
        /^NOMPOWER / {power=($3+0>0)}
        END {exit !(same && modbus && line && load && power)}' <<<"$current"; then
        trap - EXIT INT TERM HUP
        show_status "$current"
        echo "Резервная копия в $backup"
        exit 0
    fi
done
echo 'Не прошла проверка Modbus (статус, серийный номер, драйвер или показания).' >&2
show_status "${last:-}" >&2
exit 1
