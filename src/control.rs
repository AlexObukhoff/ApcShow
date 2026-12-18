use crate::{status, Result};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Command, Stdio};

const RESTART_MARKER: &str = "/run/apcshow/restart";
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
    let (option, menu, prompt, answer) = match args {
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
    if Command::new("/usr/bin/flock")
        .args([
            "/run/apcshow-modbus.lock",
            "/usr/bin/systemctl",
            "start",
            "apcupsd.service",
        ])
        .status()?
        .success()
    {
        for _ in 0..3 {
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
