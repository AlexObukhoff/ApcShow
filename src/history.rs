use crate::Result;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const HOUR: u64 = 3_600_000;

pub fn record(data: &mut Value, restore: bool) -> Result<()> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
    data["time"] = now.into();
    let cache = env::var_os("XDG_CACHE_HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|p| Path::new(&p).join(".cache")))
        .ok_or("Home directory unavailable")?;
    let dir = cache.join("apcshow");
    let saved = save(&dir, data, now, restore);
    if let Err(err) = crate::events::add(data, &dir) {
        data["eventsError"] = err.to_string().into();
    }
    saved
}

fn save(dir: &Path, data: &mut Value, now: u64, restore: bool) -> Result<()> {
    fs::create_dir_all(dir)?;
    let hour = now / HOUR;
    let file = dir.join(format!("{hour}.jsonl"));
    let cleanup = restore || !file.exists();
    let recorded = append(&file, data, now);
    if let Err(err) = read_history(dir, data, now, cleanup, restore) {
        data["restoreError"] = err.to_string().into();
    }
    recorded
}

fn append(file: &Path, data: &Value, now: u64) -> Result<()> {
    let point = json!({"device":data["device"],"minutes":data["minutes"],"time":now, "line":data["line"], "watts":data["watts"],
        "battery":data["battery"], "charge":data["charge"], "load":data["load"], "output":data["output"], "status":data["status"]});
    let mut out = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(file)?;
    out.write_all(format!("{point}\n").as_bytes())?;
    Ok(())
}

fn read_history(
    dir: &Path,
    data: &mut Value,
    now: u64,
    cleanup: bool,
    restore: bool,
) -> Result<()> {
    let hour = now / HOUR;
    if cleanup {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("jsonl") {
                continue;
            }
            let Some(n) = path
                .file_stem()
                .and_then(|s| s.to_str()?.parse::<u64>().ok())
            else {
                continue;
            };
            if n < hour.saturating_sub(24) {
                fs::remove_file(path)?;
            }
        }
    }
    if restore {
        let mut history = Vec::new();
        let mut legacy = true;
        for n in hour.saturating_sub(24)..=hour {
            let path = dir.join(format!("{n}.jsonl"));
            let bytes = match fs::read(path) {
                Ok(bytes) => bytes,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) => return Err(err.into()),
            };
            for line in bytes.split(|b| *b == b'\n').filter(|line| !line.is_empty()) {
                let mut point = serde_json::from_slice::<Value>(line).unwrap_or_default();
                let Some(t) = point["time"].as_u64() else {
                    data["restoreError"] = "Some history records could not be read".into();
                    continue;
                };
                // The untagged prefix belongs to the first UPS seen after the upgrade.
                if legacy && point.get("device").is_some() {
                    legacy = false;
                    if point["device"] != data["device"] {
                        history.clear();
                    }
                }
                if (legacy || point["device"] == data["device"])
                    && t >= now.saturating_sub(24 * HOUR)
                    && t < now
                {
                    point.as_object_mut().unwrap().remove("device");
                    history.push(point);
                }
            }
        }
        history.sort_unstable_by_key(|p| p["time"].as_u64());
        data["history"] = history.into();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_across_hours() -> Result<()> {
        let dir = env::temp_dir().join(format!(
            "apcshow-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
        ));
        fs::create_dir(&dir)?;
        let mut data = json!({"device":"one","minutes":71,"line":208.8,"serial":"private","battery":27.0,"watts":86.1,"load":12.3,"charge":100.0,"output":233.9,"status":"BOOST ONLINE"});
        fs::write(dir.join("1.jsonl"), b"{\"time\":3600000,\"line\":227.5}\n")?;
        save(&dir, &mut data, HOUR + 10000, true)?;
        assert_eq!(data["history"], json!([{"time":HOUR,"line":227.5}]));
        save(&dir, &mut data, 2 * HOUR, false)?;
        save(&dir, &mut data, 2 * HOUR + 20000, false)?;
        let mut other = json!({"device":"two","line":230});
        save(&dir, &mut other, 2 * HOUR + 30000, true)?;
        assert_eq!(other["history"], json!([]));
        read_history(&dir, &mut data, 2 * HOUR + 40000, false, true)?;
        assert_eq!(data["history"][0]["line"], 227.5);
        assert_eq!(data["history"].as_array().unwrap().len(), 4);
        fs::write(dir.join("3.jsonl"), b"broken\n\xff\n")?;
        save(&dir, &mut data, 26 * HOUR + 10000, true)?;
        assert!(!dir.join("1.jsonl").exists());
        let points = data["history"].as_array().unwrap();
        assert_eq!(points.len(), 1);
        assert_eq!(
            points[0],
            json!({"time":2 * HOUR + 20000, "minutes":71, "line":208.8,
            "battery":27.0, "watts":86.1, "load":12.3, "charge":100.0, "output":233.9, "status":"BOOST ONLINE"})
        );
        assert!(points[0].get("serial").is_none());
        assert!(data["restoreError"].is_string());
        assert!(dir.join("26.jsonl").exists());
        fs::create_dir(dir.join("4.jsonl"))?;
        let mut next = json!({"line":230.0});
        save(&dir, &mut next, 26 * HOUR + 20000, true)?;
        assert!(next["restoreError"].is_string());
        assert_eq!(fs::read_to_string(dir.join("26.jsonl"))?.lines().count(), 2);
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
