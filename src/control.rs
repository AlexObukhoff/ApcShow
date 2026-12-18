use crate::{status, Result};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Command, Stdio};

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

pub fn run(args: &[String]) -> Result<()> {
    let (managed, args) = match args.split_first() {
        Some((s, rest)) if s == "service" => (true, rest),
        _ => (false, args),
    };
    let (option, menu, prompt, answer) = match args {
        [op] if op == "test" => ("2", "2)  Perform self-test", "", "".to_owned()),
        [op, date] if op == "date" => (
            "4",
            "4)  View/Change battery date",
            "(MM/DD/YYYY), blank to quit: ",
            battery_date(date)?,
        ),
        [op] if op == "mute" || op == "sound" => (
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
                "ExecStopPost=/usr/bin/systemctl start apcupsd.service",
                "/usr/local/libexec/apcshow",
                "service",
            ])
            .args(args)
            .status()?;
        if !result.success() {
            return Err("Operation failed. Check the apcupsd service.".into());
        }
        return Ok(());
    }
    if std::env::var("RUNTIME_DIRECTORY").as_deref() != Ok("/run/apcshow") {
        return Err("Maintenance service required".into());
    }
    let data = status()?;
    if data["online"] != true
        || !data["version"]
            .as_str()
            .unwrap_or("")
            .starts_with("3.14.14 ")
        || !matches!(
            data["driver"].as_str(),
            Some("USB UPS Driver" | "MODBUS UPS Driver")
        )
    {
        return Err("Requires ONLINE status and apcupsd 3.14.14 over USB or Modbus".into());
    }
    if option == "6" && data["driver"] != "USB UPS Driver" {
        return Err("In Modbus mode, adjust the alarm on the UPS panel".into());
    }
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
                if !answered
                    || result.contains("FAILED")
                    || result.contains("don't know")
                    || result.contains("DID NOT COMPLETE")
                    || result.contains("Invalid date")
                {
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
