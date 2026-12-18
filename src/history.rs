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
        .ok_or("Недоступен домашний каталог")?;
    save(&cache.join("apcshow"), data, now, restore)
}

fn save(dir: &Path, data: &mut Value, now: u64, restore: bool) -> Result<()> {
    fs::create_dir_all(dir)?;
    let hour = now / HOUR;
    let file = dir.join(format!("{hour}.jsonl"));
    if restore || !file.exists() {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("jsonl") {
                continue;
            }
            if let Some(n) = path
                .file_stem()
                .and_then(|s| s.to_str()?.parse::<u64>().ok())
            {
                if n < hour.saturating_sub(24) {
                    fs::remove_file(path)?;
                }
            }
        }
    }
    if restore {
        let mut history = Vec::new();
        for n in hour.saturating_sub(24)..=hour {
            let path = dir.join(format!("{n}.jsonl"));
            if !path.exists() {
                continue;
            }
            for line in fs::read_to_string(path)?.lines() {
                let Ok(point) = serde_json::from_str::<Value>(line) else {
                    continue;
                };
                let Some(t) = point["time"].as_u64() else {
                    continue;
                };
                if t >= now.saturating_sub(24 * HOUR) && t < now {
                    history.push(point);
                }
            }
        }
        history.sort_unstable_by_key(|p| p["time"].as_u64());
        data["history"] = history.into();
    }
    let point = json!({"time":now, "line":data["line"], "watts":data["watts"],
        "battery":data["battery"], "charge":data["charge"], "load":data["load"]});
    let mut out = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(file)?;
    out.write_all(format!("{point}\n").as_bytes())?;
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
        let mut data = json!({"line":208.8,"serial":"private"});
        save(&dir, &mut data, HOUR, false)?;
        save(&dir, &mut data, 2 * HOUR, false)?;
        save(&dir, &mut data, 2 * HOUR + 20000, false)?;
        fs::write(dir.join("3.jsonl"), "broken\n")?;
        save(&dir, &mut data, 26 * HOUR + 10000, true)?;
        assert!(!dir.join("1.jsonl").exists());
        let points = data["history"].as_array().unwrap();
        assert_eq!(points.len(), 1);
        assert_eq!(points[0]["line"], 208.8);
        assert!(points[0].get("serial").is_none());
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
