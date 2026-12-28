use crate::Result;
use serde_json::{json, Map, Value};
use std::{fs, path::Path};

// shortcut: default EVENTSFILE only, read it from apcupsd.conf if someone moves the log.
const LOG: &str = "/var/log/apcupsd.events";

/// Parses "2026-12-06 13:47:05 +0300" into Unix milliseconds.
fn timestamp(text: &str) -> Option<i64> {
    let b = text.as_bytes();
    if b.len() < 25 || b[4] != b'-' || b[7] != b'-' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let n = |from: usize, to: usize| {
        let part = text.get(from..to)?;
        part.bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| part.parse::<i64>().ok())?
    };
    let (year, month, day) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Days since 1970-01-01, counting years from March.
    let (y, m) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let days = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + day - 719_469;
    let offset = (n(21, 23)? * 60 + n(23, 25)?) * 60;
    let offset = match b[20] {
        b'+' => offset,
        b'-' => -offset,
        _ => return None,
    };
    let seconds = days * 86400 + n(11, 13)? * 3600 + n(14, 16)? * 60 + n(17, 19)?;
    Some((seconds - offset) * 1000)
}

fn parse(log: &str) -> (Option<i64>, Vec<Value>) {
    let mut events: Vec<Value> = Vec::new();
    let (mut since, mut now) = (None, None);
    for line in log.lines() {
        // apcupsd threads can interleave, leaving a line without its own timestamp.
        now = timestamp(line).or(now);
        let Some(time) = now else { continue };
        since = since.or(now);
        let has = |text| line.contains(text);
        let start = if has("Power failure.") {
            Some(("outage", true))
        } else if has("UPS Self Test switch to battery.") {
            Some(("test", true))
        } else if has("Communications with UPS lost.") {
            Some(("lost", true))
        } else if has("Initiating system shutdown!") {
            Some(("shutdown", false))
        } else if has("UPS battery must be replaced.") {
            Some(("replace", false))
        } else if has("Battery disconnected.") {
            Some(("detached", false))
        } else {
            None
        };
        if let Some((kind, active)) = start {
            let repeated = if active {
                events
                    .iter()
                    .any(|e| e["kind"] == kind && e["active"] == true)
            } else {
                events.last().is_some_and(|e| e["kind"] == kind)
            };
            if !repeated {
                events.push(json!({"time":time,"kind":kind,"active":active,"seconds":null}));
            }
            continue;
        }
        let ended: &[&str] = if has("Power is back.") {
            &["outage", "test"]
        } else if has("UPS Self Test completed.") {
            &["test"]
        } else if has("Communications with UPS restored.") {
            &["lost"]
        } else if has("apcupsd exiting") || has("apcupsd shutdown") || has("startup succeeded") {
            // Stopping apcupsd also drops the connection. Other events end at an unknown time.
            events.retain(|e| e["kind"] != "lost" || e["active"] == false);
            events.iter_mut().for_each(|e| e["active"] = false.into());
            continue;
        } else {
            continue;
        };
        for e in &mut events {
            if e["active"] == true && ended.iter().any(|kind| e["kind"] == *kind) {
                e["active"] = false.into();
                e["seconds"] = ((time - e["time"].as_i64().unwrap_or(time)) / 1000)
                    .max(0)
                    .into();
            }
        }
    }
    events.reverse();
    (since, events)
}

/// Adds power events, newest first. apcupsd forgets the transfer reason when it restarts, so keep it.
pub fn add(data: &mut Value, dir: &Path) -> Result<()> {
    let bytes = match fs::read(LOG) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    attach(data, dir, &String::from_utf8_lossy(&bytes))
}

fn attach(data: &mut Value, dir: &Path, log: &str) -> Result<()> {
    let (since, mut events) = parse(log);
    let file = dir.join("reasons.json");
    let saved: Map<String, Value> = fs::read(&file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let current = data["transferTime"].as_str().and_then(timestamp);
    let mut reasons = Map::new();
    for e in events.iter_mut().filter(|e| e["kind"] == "outage") {
        let time = e["time"].as_i64().unwrap_or_default();
        let key = time.to_string();
        let live = data["transferReason"]
            .as_str()
            .filter(|_| current.is_some_and(|t| (t - time).abs() <= 5000));
        if let Some(reason) = live.map(Value::from).or_else(|| saved.get(&key).cloned()) {
            e["reason"] = reason.clone();
            reasons.insert(key, reason);
        }
    }
    data["eventsSince"] = since.into();
    data["events"] = events.into();
    if reasons != saved {
        let temp = dir.join("reasons.tmp");
        fs::write(&temp, Value::from(reasons).to_string())?;
        fs::rename(temp, file)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timestamps() {
        assert_eq!(timestamp("1970-01-01 00:00:00 +0000"), Some(0));
        assert_eq!(
            timestamp("2026-12-06 13:47:05 +0300  x"),
            Some(1_796_554_025_000)
        );
        assert_eq!(
            timestamp("2024-02-29 23:59:59 -0130"),
            Some(1_709_256_599_000)
        );
        for bad in [
            "",
            "apcupsd shutdown succeeded here",
            "2026-13-06 13:47:05 +0300",
            "2026-12-06 13:47:05 Я0300",
        ] {
            assert_eq!(timestamp(bad), None);
        }
    }
    #[test]
    fn journal() {
        let (since, events) = parse(
            "\
2026-12-06 13:00:00 +0300  apcupsd 3.14.14 (31 May 2016) debian startup succeeded
2026-12-06 13:47:05 +0300  Power failure.
2026-12-06 13:47:11 +0300  Running on UPS batteries.
2026-12-06 13:47:13 +0300  Mains returned. No longer on UPS batteries.
2026-12-06 13:47:13 +0300  Power is back. UPS running on mains.
2026-12-06 14:00:00 +0300  UPS Self Test switch to battery.
2026-12-06 14:00:09 +0300  UPS Self Test completed.
2026-12-06 14:00:09 +0300  Power is back. UPS running on mains.
2026-12-07 10:00:00 +0300  Communications with UPS lost.
2026-12-07 10:01:00 +0300  Communications with UPS lost.
2026-12-07 10:02:00 +0300  Communications with UPS restored.
2026-12-19 16:19:27 +0300  apcupsd exiting, signal 15
2026-12-19 16:19:27 +0300  2026-12-19 16:19:27 +0300  Communications with UPS lost.
apcupsd shutdown succeeded

2026-12-20 10:00:00 +0300  Power failure.
2026-12-20 10:30:00 +0300  Initiating system shutdown!
2026-12-20 10:30:01 +0300  apcupsd exiting, signal 15
2026-12-21 10:00:00 +0300  Power failure.
",
        );
        assert_eq!(since, timestamp("2026-12-06 13:00:00 +0300"));
        let summary: Vec<_> = events
            .iter()
            .map(|e| {
                (
                    e["kind"].as_str().unwrap(),
                    e["seconds"].as_i64(),
                    e["active"] == true,
                )
            })
            .collect();
        assert_eq!(
            summary,
            [
                ("outage", None, true),
                ("shutdown", None, false),
                ("outage", None, false),
                ("lost", Some(120), false),
                ("test", Some(9), false),
                ("outage", Some(8), false),
            ]
        );
        assert_eq!(parse("garbage\n").1.len(), 0);
    }
    #[test]
    fn reason_survives_restart() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("apcshow-reasons-{}", std::process::id()));
        fs::create_dir_all(&dir)?;
        let log = "2026-12-05 10:00:00 +0300  Power failure.\n2026-12-05 10:00:09 +0300  Power is back.\n2026-12-06 13:47:05 +0300  Power failure.\n";
        let mut data =
            json!({"transferReason":"Low line voltage","transferTime":"2026-12-06 13:47:05 +0300"});
        attach(&mut data, &dir, log)?;
        assert_eq!(data["events"][0]["reason"], "Low line voltage");
        assert!(data["events"][1]["reason"].is_null());
        let mut later = json!({});
        attach(&mut later, &dir, log)?;
        assert_eq!(later["events"], data["events"]);
        attach(&mut later, &dir, "")?;
        assert_eq!(fs::read_to_string(dir.join("reasons.json"))?, "{}");
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
