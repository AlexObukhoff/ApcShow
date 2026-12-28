# APC Show for Cinnamon

**English** · [Русский](readme.ru.md)

Monitor an APC UPS from the Cinnamon panel, the desktop, or both. The panel applet shows battery charge and estimated runtime. The desktop desklet keeps voltage and load charts visible. Both offer up to 24 hours of history and optional maintenance controls.

![Expanded view with voltage and power charts, power events, battery age and shutdown limits](preview-en.png)

## Install

APC Show was developed on Linux Mint with Cinnamon. The applet and desklet share one poll every 10 seconds and one history. Monitoring runs as your desktop user.

If `apcaccess` times out after five seconds, APC Show retries once a minute to avoid piling up requests. Click **Retry** to check immediately. Normal polling resumes as soon as the command responds.

1. Install Rust with Cargo, GNU Make, and `gettext` for `msgfmt`. Configure `apcupsd` for your UPS.
2. Check that the local daemon returns a model and status.

   ```sh
   /usr/sbin/apcaccess status 127.0.0.1:3551
   ```

3. From the project directory, build and install both widgets.

   ```sh
   make install
   ```

4. In **System Settings**, open **Applets** for the panel or **Desklets** for the desktop. Select **APC Show** and click **+**. You can enable both.

To install just one widget, use `make install-applet` or `make install-desklet`.

Use `make install DESTDIR=/tmp/stage` to stage both widgets and translations. If you specify `DEST` (applet) or `DESKLET_DEST` (desklet), only the specified widgets are installed. Set `LOCALEDIR` separately to redirect translations.

The applet lives in `~/.local/share/cinnamon/applets/apcshow@AlexObukhoff`. The desklet lives in `~/.local/share/cinnamon/desklets/apcshow-desklet@AlexObukhoff`. To update, run `make install` again and reload each active widget. The [maintenance helper](#maintenance) is optional.

After upgrading from the old UUIDs, remove the old widgets from the panel and desktop and add the new ones. Cinnamon stores preferences separately for each UUID.

## Choose a language

Right-click the panel icon or the desklet and open **Language**. Each widget remembers its own language. Choose **Automatic**, **English**, or **Русский**. The change takes effect immediately and survives a restart. Automatic mode follows the first supported language in Cinnamon’s preferences and falls back to English.

Cinnamon controls the language of its standard menu items and applet catalog. External tools may display diagnostics in their own language.

## Read the dashboard

Hover over the panel icon for battery voltage, the number of transfers to battery power, and the battery replacement date. Click it for the compact view. Choose **Details** or **Details and controls** on either widget to expand it. The desklet starts compact and remembers its view and chart period across restarts.

| Reading | Meaning |
| --- | --- |
| Charge | Remaining battery charge (`BCHARGE`). |
| Runtime left | Estimated minutes of battery operation at the current load (`TIMELEFT`). |
| On battery | Seconds spent on battery during the current outage (`TONBATT`). |
| Load | Percentage of rated load (`LOADPCT`). Each of the 20 segments represents 5 percentage points. Above 100%, the bar turns red and the number shows the actual percentage. |
| Input voltage | Utility voltage (`LINEV`). If unavailable, the chart shows battery voltage (`BATTV`). |
| Boost and trim | Amber bands in the expanded view mark periods when the UPS raised or lowered the voltage. The amber line is the output voltage (`OUTPUTV`). The line below the chart shows the lowest and highest input voltage, and how often and for how long the UPS regulated it in the selected period. |
| Temperature | Temperature reported by the UPS (`ITEMP`), shown in the expanded view. |
| Energy for the period | Estimated energy delivered to the load during the selected period. Gaps in the history are not counted. |
| Battery age | Years since the battery replacement date (`BATTDATE`). After three years, both widgets suggest planning a replacement. |
| Load power | Estimated output in watts, calculated as `LOADPCT × NOMPOWER / 100`. The ≈ symbol marks the estimate. Wall consumption can differ because of conversion losses and battery charging. |

Both widgets hide missing readings and keep reported zeros. The load bar needs `LOADPCT`. The dashboard selects up to two charts. It prefers input or battery voltage and load power or load percentage, then fills free slots with charge and runtime. A single chart gets more height. With no charts, the period selector disappears.

### Charts and history

Hover over either chart to see both readings at the same time. **Auto** fits the available history to the chart, up to 24 hours in the expanded view and one hour in the compact view. **15 min**, **1 hour**, **6 hours**, and **24 hours** show fixed periods ending now. Gaps longer than 25 seconds remain blank. History saved by versions that did not record the UPS status has no boost or trim marks.

APC Show restores the last 24 hours from hourly files in `$XDG_CACHE_HOME/apcshow` (usually `~/.cache/apcshow`). It records timestamps, input, output and battery voltages, UPS status, load power, load percentage, charge, runtime and a device identifier derived from the serial number. The raw serial number is not stored. Without a serial number, devices of the same model share history. History recorded before device identifiers were introduced is shown only for the first UPS seen after the upgrade. It removes expired files on startup and at the start of a new hour. Damaged records are skipped with a warning. New readings are saved even when restoration fails. Recording stops when both widgets are disabled.

### Power events

The expanded view lists the last three power events: outages, self-tests, lost UPS connection, computer shutdowns and battery problems. **All events** replaces the charts with the full list. The data comes from `/var/log/apcupsd.events`, which apcupsd trims to the size set by `EVENTSFILEMAX`. Connection losses caused by stopping `apcupsd` are hidden. Self-tests started from the widget are not listed because `apcupsd` is stopped while they run.

apcupsd reports the reason for the last transfer to battery (`LASTXFER`) until it restarts. APC Show saves it in `reasons.json` next to the history. Reasons are missing for outages that happened while both widgets were off.

### Notifications

With the panel applet enabled, a five-second popup appears next to the panel icon when the UPS changes state or communication is lost or restored. It shows input voltage and load power on utility power, or charge and estimated runtime on battery. Click the icon to dismiss the popup and open the menu.

The first poll is silent. Changes in readings alone do not trigger popups. A transition that reverses between two 10-second polls can go undetected.

## Maintenance

To enable controls, install `zenity` and `pkexec`. The helper requires systemd, `apctest`, and **apcupsd 3.14.14** with the USB or Modbus driver. Run this command from the project directory to install or update the root-owned helper at `/usr/local/libexec/apcshow`.

```sh
make control
```

**Save your work before starting a self-test.** The UPS briefly switches the load to battery power. Each operation requires confirmation and authorization. A temporary systemd service stops `apcupsd` to give `apctest` access to the UPS. The operation has a 90-second limit. If maintenance began stopping the daemon, `ExecStopPost` restarts it and checks for a UPS response. Recovery can take longer. If you see a recovery warning, check `systemctl status apcupsd` and `apcaccess` immediately. Automatic shutdown through `apcupsd` is unavailable while monitoring is stopped.

Controls require utility power. The dashboard offers self-test, battery date and USB alarm controls only when the UPS reports `SELFTEST`, `BATTDATE` and `ALARMDEL`, respectively. These fields suggest support but do not guarantee it. The helper checks the actual `apctest` menu before sending a command.

- **Self-test** starts a battery test. The expanded view shows the last reported result.
- **Computer shutdown** sets the charge (`BATTERYLEVEL`, 5–50%) and runtime (`MINUTES`, 3–30 minutes) at which apcupsd shuts the computer down on battery power. The runtime limit cannot exceed half of the current estimate. The previous configuration is kept in `/etc/apcupsd/apcupsd.conf.apcshow-backup`. If apcupsd does not confirm the new values, the old file is restored. The third condition, `TIMEOUT`, is neither shown nor changed.
- **Battery replacement** writes the replacement date (`BATTDATE`). The UPS manufacture date is a separate field (`MANDATE`).
- **Alarm** offers on/off controls in USB mode. In Modbus mode, use the UPS front panel.

## Optional apcupsd watchdog

`make install` leaves this feature off. To install and enable the system timer independently of Cinnamon, run `make watchdog` from the project directory. It uses sudo and requires systemd, Bash, `flock`, `timeout` and `apcaccess`.

The timer checks `127.0.0.1:3551` about once a minute. It retries after five seconds if the query times out after five seconds, `STATUS` is empty or it contains `COMMLOST`. Three consecutive failures trigger a restart of the same running `apcupsd` instance. A missing `STATUS` line, a connection refusal, battery operation or shutdown does not trigger a restart. The watchdog respects manually stopped services and shares the lock with maintenance and Modbus setup.

When present, `STATFLAG` supplies battery, low-charge, shutdown and slave communication flags that `COMMLOST` can hide. These flags prevent a restart on a lost or empty status. A malformed bitmask, an unknown status or either spelling of `SLAVEDOWN` / `SLAVE_DOWN` blocks recovery. Only a recognized `ONLINE` or `ONBATT` response without communication or shutdown errors clears the restart guard.

The watchdog checks the UPS status again after restarting. It allows **one attempt per uninterrupted outage** and at least ten minutes between attempts. If recovery fails, checks continue but another restart requires a valid status first. The restart guard resets on reboot.

**Without a current UPS status, the watchdog cannot tell whether the UPS is on battery.** Restarting briefly interrupts automatic shutdown protection. If the restart fails, check the journal and restore monitoring manually.

```sh
systemctl list-timers apcshow-watchdog.timer
journalctl -u apcshow-watchdog.service -n 30
```

To disable future checks, run `sudo systemctl disable --now apcshow-watchdog.timer`. A check already in progress can finish.

## Missing input voltage or load

On the Smart-UPS 1000 tested here (USB `051d:0003`, firmware `UPS 09.2 ID=18`), the USB HID driver reported battery voltage but omitted input voltage and load. Switching to Modbus over the same USB cable exposed `LINEV`, `LOADPCT`, and `NOMPOWER`. If you already see these fields, skip this section.

1. Check that your model supports Modbus over USB. Enable it in the UPS advanced configuration menu, sometimes labeled **Ser + USB**. See the [apcupsd manual, MODBUS Driver](https://fossies.org/linux/apcupsd/doc/manual/manual.html).
2. Check that `/etc/apcupsd/apcupsd.conf` contains `UPSCABLE usb`, `UPSTYPE usb`, and an empty `DEVICE` line. The script requires a serial number and refuses to overwrite an existing backup.
3. With stable utility power, run the following commands. Restarting the daemon briefly interrupts monitoring.

   ```sh
   sudo ./enable-modbus.sh
   apcaccess
   ```

The [script](enable-modbus.sh) backs up the configuration, changes only `UPSTYPE usb` to `UPSTYPE modbus`, and restarts the service. It checks the serial number, driver, online status, and all three readings. Both `BOOST ONLINE` (raising voltage) and `TRIM ONLINE` (lowering voltage) count as online. If verification fails, the script restores the backup and restarts the service.

To return to USB after a successful switch, use the following commands **only if you have made no other configuration changes since the switch**. Otherwise, edit just `UPSTYPE` to preserve your changes.

```sh
sudo mv /etc/apcupsd/apcupsd.conf.before-apcshow /etc/apcupsd/apcupsd.conf
sudo systemctl restart apcupsd
apcaccess
```

## Troubleshooting and tests

After a failed operation or interrupted driver switch, check the service and compare the raw readings with the Rust program’s JSON output.

```sh
systemctl status apcupsd
apcaccess
./target/release/apcshow
```

Run `make check` with Node.js and `cjs` installed to check syntax and run the Rust, Modbus, applet, and desklet tests. These checks do not send commands to your UPS.

## License

APC Show is released under the [MIT License](LICENSE).
