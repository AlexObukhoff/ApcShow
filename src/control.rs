use crate::{status, Result};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use std::{fs, path::Path};

const RESTART_MARKER: &str = "/run/apcshow/restart";
const CONFIG: &str = "/etc/apcupsd/apcupsd.conf";
/// Exists only while new limits are unconfirmed. Recovery puts it back.
const ORIGINAL_CONFIG: &str = "/run/apcshow/apcupsd.conf";
const RECOVERY_WARNING: &str = "UPS monitoring has not been confirmed. Check apcupsd immediately.";

fn battery_date(date: &str) -> Result<String> {
    if date.len() != 10
        || !date.bytes().all(|b| b.is_ascii_digit() || b == b'-')
        || date < "2000-01-01"
    {
        return Err("Enter a date in YYYY-MM-DD format".into());
    }
    let formatted = Command::new("/usr/bin/date")
        .args(["-d", date, "+%F"])
        .output()?;
    let today = Command::new("/usr/bin/date").arg("+%F").output()?;
    if !formatted.status.success()
        || !today.status.success()
        || std::str::from_utf8(&formatted.stdout)?.trim() != date
        || date > std::str::from_utf8(&today.stdout)?.trim()
    {
        return Err("Check the battery replacement date".into());
    }
    Ok(format!("{}/{}/{}", &date[5..7], &date[8..], &date[..4]))
}

fn parse_limits(charge: &str, minutes: &str) -> Result<(u32, u32)> {
    match (charge.parse(), minutes.parse()) {
        (Ok(c @ 5..=50), Ok(m @ 3..=30)) => Ok((c, m)),
        _ => Err("Shutdown limits must be 5-50% and 3-30 minutes".into()),
    }
}

/// Rejects limits that would shut the computer down soon after an outage starts.
fn check_reserve(data: &serde_json::Value, charge: u32, minutes: u32) -> Result<()> {
    if data["charge"].as_f64().is_some_and(|now| f64::from(charge) >= now)
        || data["minutes"].as_f64().is_some_and(|now| f64::from(minutes) * 2. > now)
    {
        return Err("The limits are too high for the current charge and runtime".into());
    }
    Ok(())
}

fn with_limits(config: &str, charge: u32, minutes: u32) -> Result<String> {
    let mut found = [0, 0];
    let mut out = String::with_capacity(config.len() + 8);
    for line in config.split_inclusive('\n') {
        let key = line.split_whitespace().next().unwrap_or_default();
        if key.eq_ignore_ascii_case("BATTERYLEVEL") {
            found[0] += 1;
            out += &format!("BATTERYLEVEL {charge}\n");
        } else if key.eq_ignore_ascii_case("MINUTES") {
            found[1] += 1;
            out += &format!("MINUTES {minutes}\n");
        } else {
            out += line;
        }
    }
    if found != [1, 1] {
        return Err("apcupsd.conf must contain one BATTERYLEVEL and one MINUTES line".into());
    }
    Ok(out)
}

fn replace_config(text: &str) -> Result<()> {
    let path = fs::canonicalize(CONFIG)?;
    let temp = path.with_extension("conf.apcshow-new");
    fs::write(&temp, text)?;
    fs::set_permissions(&temp, fs::metadata(&path)?.permissions())?;
    fs::File::open(&temp)?.sync_all()?;
    fs::rename(temp, path)?;
    Ok(())
}

/// Any error leaves ORIGINAL_CONFIG behind, so `recover` rolls the change back.
fn set_limits(data: &serde_json::Value, charge: u32, minutes: u32) -> Result<()> {
    check_reserve(data, charge, minutes)?;
    let config = fs::read_to_string(CONFIG)?;
    let changed = with_limits(&config, charge, minutes)?;
    fs::copy(CONFIG, format!("{CONFIG}.apcshow-backup"))?;
    fs::File::create(RESTART_MARKER)?;
    fs::write(ORIGINAL_CONFIG, config)?;
    replace_config(&changed)?;
    if !Command::new("/usr/bin/systemctl")
        .args(["restart", "apcupsd.service"])
        .status()?
        .success()
    {
        return Err("Could not restart apcupsd".into());
    }
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(40) {
        if status().is_ok_and(|d| {
            d["limitCharge"] == f64::from(charge) && d["limitMinutes"] == f64::from(minutes)
        }) {
            fs::remove_file(ORIGINAL_CONFIG)?;
            println!("Shutdown limits saved");
            return Ok(());
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    Err("apcupsd did not confirm the new limits".into())
}

pub fn supported(data: &serde_json::Value) -> bool {
    data["online"] == true
        && data["version"]
            .as_str()
            .is_some_and(|v| v.starts_with("3.14.14 "))
        && matches!(
            data["driver"].as_str(),
            Some("USB UPS Driver" | "MODBUS UPS Driver")
        )
}

pub fn run(args: &[String]) -> Result<()> {
    let (managed, args) = match args.split_first() {
        Some((s, rest)) if s == "service" => (true, rest),
        _ => (false, args),
    };
    if managed {
        if std::env::var("RUNTIME_DIRECTORY").as_deref() != Ok("/run/apcshow") {
            return Err("Maintenance service required".into());
        }
        if matches!(args, [op] if op == "recover") {
            return recover();
        }
    }
    let alarm = matches!(args, [op] if op == "mute" || op == "sound");
    let limits = match args {
        [op, charge, minutes] if op == "limits" => Some(parse_limits(charge, minutes)?),
        _ => None,
    };
    let (option, menu, prompt, answer) = match args {
        _ if limits.is_some() => ("", "", "", String::new()),
        [op] if op == "test" => ("2", "2)  Perform self-test", "", "".to_owned()),
        [op, date] if op == "date" => (
            "4",
            "4)  View/Change battery date",
            "(MM/DD/YYYY), blank to quit: ",
            battery_date(date)?,
        ),
        [op] if alarm => (
            "6",
            "6)  View/Change alarm behavior",
            "Your choice: ",
            if op == "mute" { "D" } else { "E" }.to_owned(),
        ),
        _ => return Err("Unknown command".into()),
    };
    if !managed {
        // The system manager restores monitoring even if the desktop session exits.
        let result = Command::new("/usr/bin/systemd-run")
            .args([
                "--quiet",
                "--pipe",
                "--wait",
                "--collect",
                "--unit=apcshow-maintenance",
                "-p",
                "RuntimeMaxSec=90",
                "-p",
                "RuntimeDirectory=apcshow",
                "-p",
                "WorkingDirectory=/run/apcshow",
                "-p",
                "ExecStopPost=/usr/local/libexec/apcshow service recover",
                "/usr/bin/flock",
                "-n",
                "/run/apcshow-modbus.lock",
                "/usr/local/libexec/apcshow",
                "service",
            ])
            .args(args)
            .status()?;
        if !result.success() {
            if status().is_err() {
                return Err(RECOVERY_WARNING.into());
            }
            return Err("Operation failed. Check the apcupsd service.".into());
        }
        return Ok(());
    }
    let data = status()?;
    if !supported(&data) {
        return Err("Requires ONLINE status and apcupsd 3.14.14 over USB or Modbus".into());
    }
    if alarm && data["driver"] != "USB UPS Driver" {
        return Err("In Modbus mode, adjust the alarm on the UPS panel".into());
    }
    if let Some((charge, minutes)) = limits {
        return set_limits(&data, charge, minutes);
    }
    std::fs::File::create(RESTART_MARKER)?;
    if !Command::new("/usr/bin/systemctl")
        .args(["stop", "apcupsd.service"])
        .status()?
        .success()
    {
        return Err("Could not stop apcupsd".into());
    }
    let mut child = Command::new("/usr/bin/stdbuf")
        .args(["-o0", "/usr/sbin/apctest"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let result = interact(&mut output, &mut input, option, menu, prompt, &answer);
    if result.is_err() {
        let _ = child.kill();
    }
    drop(input);
    let code = child.wait()?;
    result?;
    if !code.success() {
        return Err("apctest failed".into());
    }
    Ok(())
}

fn recover() -> Result<()> {
    if !std::path::Path::new(RESTART_MARKER).try_exists()? {
        return Ok(());
    }
    let rollback = Path::new(ORIGINAL_CONFIG).try_exists()?;
    if rollback {
        replace_config(&fs::read_to_string(ORIGINAL_CONFIG)?)?;
    }
    if Command::new("/usr/bin/flock")
        .args([
            "/run/apcshow-modbus.lock",
            "/usr/bin/systemctl",
            if rollback { "restart" } else { "start" },
            "apcupsd.service",
        ])
        .status()?
        .success()
    {
        for _ in 0..10 {
            if status().is_ok() {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    }
    Err(RECOVERY_WARNING.into())
}

fn confirmed(result: &str, answer: &str) -> bool {
    if [
        "FAILED",
        "don't know",
        "DID NOT COMPLETE",
        "Invalid date",
        "ERROR",
        "Illegal response",
        "TIMEOUT",
    ]
    .iter()
    .any(|message| result.contains(message))
    {
        return false;
    }
    match answer {
        "" => matches!(
            result
                .rsplit_once("Result of last self test: ")
                .map(|(_, value)| value.trim()),
            Some("PASSED" | "PASSED (PROTOCOL)" | "PASSED (LOCAL UI)" | "PASSED (INTERNAL)")
        ),
        "D" | "E" => result
            .rsplit_once("New alarm setting:")
            .is_some_and(|(_, value)| {
                value.trim().eq_ignore_ascii_case(if answer == "D" {
                    "disabled"
                } else {
                    "enabled"
                })
            }),
        date => result
            .split_once("Writing new date...")
            .is_some_and(|(_, reply)| {
                let reply = reply.trim();
                reply.starts_with("SUCCESS")
                    && reply.ends_with(&format!("Current battery date: {date}"))
            }),
    }
}

fn interact(
    reader: &mut impl BufRead,
    writer: &mut impl Write,
    option: &str,
    menu: &str,
    prompt: &str,
    answer: &str,
) -> Result<()> {
    let mut text = String::new();
    let mut selected = false;
    let mut answered = prompt.is_empty();
    for byte in reader.bytes().take(65536) {
        text.push(byte? as char);
        if selected && !answered && text.ends_with(prompt) {
            writeln!(writer, "{answer}")?;
            answered = true;
        }
        if text.ends_with("Q) Quit") {
            if !selected {
                if !text.contains(menu) {
                    return Err("Command not found in the apctest menu".into());
                }
                writeln!(writer, "{option}")?;
                selected = true;
                text.clear();
            } else {
                writeln!(writer, "Q")?;
                let result = text.split("1)  Test kill").next().unwrap().trim();
                println!("{result}");
                if !answered || !confirmed(result, answer) {
                    return Err("The UPS did not confirm the operation".into());
                }
                return Ok(());
            }
        }
    }
    Err("Unexpected response from apctest".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn date_validation() {
        assert_eq!(battery_date("2024-02-29").unwrap(), "02/29/2024");
        for bad in ["2025-02-29", "1\n", "2025-01-01\n1", "2099-01-01"] {
            assert!(battery_date(bad).is_err())
        }
    }
    #[test]
    fn shutdown_limits() {
        assert_eq!(parse_limits("10", "5").unwrap(), (10, 5));
        for (c, m) in [("4", "5"), ("51", "5"), ("10", "2"), ("10", "31"), ("10\n", "5"), ("-10", "5"), ("", "")] {
            assert!(parse_limits(c, m).is_err());
        }
        let conf = "# BATTERYLEVEL 1\nBATTERYLEVEL 5\r\n#MINUTES 9\n  minutes 3 # note\nTIMEOUT 0";
        assert_eq!(
            with_limits(conf, 10, 6).unwrap(),
            "# BATTERYLEVEL 1\nBATTERYLEVEL 10\n#MINUTES 9\nMINUTES 6\nTIMEOUT 0"
        );
        for bad in ["", "MINUTES 3\n", "BATTERYLEVEL 5\nMINUTES 3\nMINUTES 4\n"] {
            assert!(with_limits(bad, 10, 6).is_err());
        }
        let now = serde_json::json!({"charge":100.0,"minutes":12.0});
        assert!(check_reserve(&now, 50, 6).is_ok());
        assert!(check_reserve(&now, 50, 7).is_err());
        assert!(check_reserve(&serde_json::json!({"charge":10.0}), 10, 3).is_err());
    }
    #[test]
    fn command_results() {
        for (text, ok) in [
            ("Result of last self test: PASSED", true),
            ("Result of last self test: PASSED (PROTOCOL)", true),
            ("Result of last self test: FAILED", false),
            ("ERROR READING STATUS", false),
            ("INITIATED", false),
            ("TEST DID NOT COMPLETE", false),
            ("UNKNOWN", false),
        ] {
            let reply = format!(
                "2)  Perform self-test\n Q) Quit\n{text}\n1)  Test kill UPS power\n Q) Quit"
            );
            let mut keys = vec![];
            assert_eq!(
                interact(
                    &mut reply.as_bytes(),
                    &mut keys,
                    "2",
                    "2)  Perform self-test",
                    "",
                    ""
                )
                .is_ok(),
                ok
            );
            assert_eq!(keys, b"2\nQ\n");
        }
        assert!(!confirmed("Writing new date...SUCCESS", "01/02/2025"));
        assert!(confirmed("Writing new date...SUCCESS\nWaiting for change to take effect...SUCCESS\nCurrent battery date: 01/02/2025", "01/02/2025"));
        assert!(!confirmed(
            "Writing new date...SUCCESS\nCurrent battery date: 01/01/2025",
            "01/02/2025"
        ));
        assert!(!confirmed("New alarm setting: ENABLED", "D"));
        assert!(confirmed("New alarm setting: ENABLED", "E"));
    }

    #[test]
    fn alarm_menu() {
        let mut keys = vec![];
        let mut reply = &b"6)  View/Change alarm behavior\n Q) Quit\n D to Disable alarms\n Q to Quit with no changes\nYour choice: New alarm setting: Disabled\n1)  Test kill UPS power\n Q) Quit"[..];
        interact(
            &mut reply,
            &mut keys,
            "6",
            "6)  View/Change alarm behavior",
            "Your choice: ",
            "D",
        )
        .unwrap();
        assert_eq!(keys, b"6\nD\nQ\n");
    }
    #[test]
    fn no_date_sent_to_main_menu() {
        let mut keys = vec![];
        let mut reply = &b"4)  View/Change battery date\n Q) Quit\nUnsupported\n Q) Quit"[..];
        assert!(interact(
            &mut reply,
            &mut keys,
            "4",
            "4)  View/Change battery date",
            "blank to quit: ",
            "10/01/2025"
        )
        .is_err());
        assert_eq!(keys, b"4\nQ\n");
    }
}
