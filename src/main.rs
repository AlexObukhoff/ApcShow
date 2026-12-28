mod control;
mod events;
mod history;
use serde_json::{json, Value};
use std::{
    collections::{hash_map::DefaultHasher, HashMap},
    error::Error,
    hash::{Hash, Hasher},
    process::Command,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn parse(raw: &str) -> Result<Value> {
    let fields: HashMap<_, _> = raw
        .lines()
        .filter_map(|line| line.split_once(':'))
        .map(|(k, v)| (k.trim(), v.trim()))
        .collect();
    let get = |key: &str| fields.get(key).copied();
    let number = |key| {
        get(key)?
            .split_whitespace()
            .next()?
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite() && *v >= 0.)
    };
    let field = |key| get(key).filter(|v| !v.is_empty() && !v.eq_ignore_ascii_case("N/A"));
    let status = get("STATUS").ok_or("Missing STATUS field")?;
    let mut flags: Vec<_> = status.split_whitespace().collect();
    flags.sort_unstable();
    let has = |flag| flags.contains(&flag);
    if has("COMMLOST") || has("SLAVEDOWN") || has("SLAVE_DOWN") || status.is_empty() {
        return Err("Lost connection to UPS".into());
    }
    let (label, color, online) = match flags.as_slice() {
        ["ONLINE"] => ("Utility power", "#68e2b2", true),
        ["BOOST", "ONLINE"] => ("Utility · Boost", "#ffbe68", true),
        ["ONLINE", "TRIM"] => ("Utility · Trim", "#ffbe68", true),
        _ if has("LOWBATT") => ("Low battery", "#ff8383", false),
        _ if has("ONBATT") => ("Battery power", "#ffbe68", false),
        _ if has("REPLACEBATT") => ("Replace battery", "#ff8383", false),
        _ => (status, "#ffbe68", false),
    };
    let load = number("LOADPCT");
    let watts = load
        .zip(number("NOMPOWER").filter(|p| *p > 0.))
        .map(|(l, p)| l * p / 100.);
    let model = field("MODEL").unwrap_or("APC");
    // Keep raw serial numbers out of the widget and its history.
    let mut device = DefaultHasher::new();
    field("SERIALNO").unwrap_or(model).hash(&mut device);
    Ok(json!({
        "model":model,"device":format!("{:016x}",device.finish()), "driver":get("DRIVER"),
        "status":flags.join(" "),"label":label,"color":color,"online":online,
        "charge":number("BCHARGE"),"minutes":number("TIMELEFT"),
        "battery":number("BATTV"),"line":number("LINEV"),"load":load,"watts":watts,
        "output":number("OUTPUTV"),"temperature":number("ITEMP"),
        "transferReason":field("LASTXFER").filter(|r| !matches!(*r, "No transfers since turnon" | "UNKNOWN EVENT")),
        "transferTime":field("XONBATT"),
        "limitCharge":number("MBATTCHG"),"limitMinutes":number("MINTIMEL"),
        "test":field("SELFTEST"),"date":field("BATTDATE"),"alarm":field("ALARMDEL"),
        "onBattery":number("TONBATT"),"transfers":number("NUMXFERS"),"version":get("VERSION")
    }))
}

fn status() -> Result<Value> {
    let out = Command::new("/usr/bin/timeout")
        .args(["5", "/usr/sbin/apcaccess", "status", "127.0.0.1:3551"])
        .output()?;
    status_output(out)
}

fn status_output(out: std::process::Output) -> Result<Value> {
    if out.status.code() == Some(124) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "No response from apcupsd within 5 seconds.",
        )
        .into());
    }
    if !out.status.success() {
        return Err(format!(
            "Cannot connect to apcupsd.\n{}",
            String::from_utf8_lossy(&out.stderr).trim()
        )
        .into());
    }
    parse(std::str::from_utf8(&out.stdout)?)
}

fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.is_empty() || matches!(args.as_slice(), [op] if op == "--poll" || op == "--restore") {
        match status() {
            Ok(mut data) => {
                data["controls"] = control::supported(&data).into();
                if let Some(op) = args.first() {
                    if let Err(e) = history::record(&mut data, op == "--restore") {
                        data["historyError"] = e.to_string().into();
                    }
                }
                println!("{data}");
            }
            Err(e) => {
                let timed_out = e
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|err| err.kind() == std::io::ErrorKind::TimedOut);
                println!("{}", json!({"error":e.to_string(), "timedOut":timed_out}));
            }
        }
    } else if let Err(e) = control::run(&args) {
        eprintln!("{e}");
        std::process::exit(1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn poll_timeout() {
        use std::os::unix::process::ExitStatusExt;
        let failure = |code| {
            status_output(std::process::Output {
                status: std::process::ExitStatus::from_raw(code << 8),
                stdout: vec![],
                stderr: b"connection refused".to_vec(),
            })
            .unwrap_err()
        };
        assert_eq!(
            failure(124)
                .downcast_ref::<std::io::Error>()
                .unwrap()
                .kind(),
            std::io::ErrorKind::TimedOut
        );
        assert!(failure(1).to_string().contains("connection refused"));
    }
    #[test]
    fn usb() {
        let d=parse("MODEL : Smart-UPS 1000 \nSTATUS : ONLINE\nTIMELEFT : 71.0 Minutes\nBATTV : 27.0 Volts\nTONBATT : 0 Seconds\nMANDATE : 2015-03-08").unwrap();
        assert_eq!(d["battery"], 27.);
        assert_eq!(d["minutes"], 71.);
        assert_eq!(d["onBattery"], 0.);
        for k in ["line", "watts", "date"] {
            assert!(d[k].is_null())
        }
    }
    #[test]
    fn device_identity() {
        let a =
            parse("STATUS : ONLINE\nMODEL : A\nSERIALNO : private-1\nSELFTEST : N/A\nBATTDATE : ")
                .unwrap();
        let b = parse("STATUS : ONLINE\nMODEL : A\nSERIALNO : private-2").unwrap();
        assert_ne!(a["device"], b["device"]);
        assert!(!a.to_string().contains("private"));
        assert!(a["test"].is_null() && a["date"].is_null());
        let fallback = parse("STATUS : ONLINE\nMODEL : A\nSERIALNO : N/A").unwrap();
        assert_eq!(
            fallback["device"],
            parse("STATUS : ONLINE\nMODEL : A").unwrap()["device"]
        );
        assert_ne!(
            fallback["device"],
            parse("STATUS : ONLINE\nMODEL : B").unwrap()["device"]
        );
    }
    #[test]
    fn controls() {
        for (driver, version, status, expected) in [
            ("USB UPS Driver", "3.14.14 (Debian)", "ONLINE", true),
            (
                "MODBUS UPS Driver",
                "3.14.14 (Debian)",
                "BOOST ONLINE",
                true,
            ),
            ("Other", "3.14.14 (Debian)", "ONLINE", false),
            ("USB UPS Driver", "3.14.140 (Debian)", "ONLINE", false),
            ("USB UPS Driver", "3.14.14 (Debian)", "ONBATT", false),
        ] {
            let d = parse(&format!(
                "STATUS : {status}\nVERSION : {version}\nDRIVER : {driver}"
            ))
            .unwrap();
            assert_eq!(control::supported(&d), expected);
        }
    }

    #[test]
    fn regulated_mains() {
        let d = parse("STATUS   : BOOST ONLINE \nLINEV    : 208.8 Volts\nOUTPUTV  : 233.9 Volts\nITEMP    : 30.6 C\nMBATTCHG : 5 Percent\nMINTIMEL : 3 Minutes\nLOADPCT  : 12.3 Percent\nNOMPOWER : 700 Watts").unwrap();
        assert_eq!(d["online"], true);
        assert_eq!(d["status"], "BOOST ONLINE");
        assert_eq!(
            parse("STATUS : ONLINE   BOOST").unwrap()["status"],
            d["status"]
        );
        assert_eq!(d["line"], 208.8);
        assert_eq!(d["output"], 233.9);
        assert_eq!(d["temperature"], 30.6);
        assert_eq!((&d["limitCharge"], &d["limitMinutes"]), (&5.0.into(), &3.0.into()));
        assert!((d["watts"].as_f64().unwrap() - 86.1).abs() < 0.001);
        let trim = parse("STATUS : TRIM ONLINE").unwrap();
        assert_eq!(trim["online"], true);
        assert_eq!(trim["status"], "ONLINE TRIM");
        assert_eq!(trim["label"], "Utility · Trim");
        assert_eq!(d["label"], "Utility · Boost");
        assert_eq!(parse("STATUS : ONLINE").unwrap()["label"], "Utility power");
        assert_eq!(parse("STATUS : ONBATT").unwrap()["label"], "Battery power");
        for flags in ["ONBATT", "ONLINE LOWBATT", "REPLACEBATT ONLINE", "BOOST"] {
            assert_eq!(
                parse(&format!("STATUS : {flags}")).unwrap()["online"],
                false
            );
        }
    }

    #[test]
    fn modbus() {
        let d=parse("STATUS : ONBATT LOWBATT\nLINEV : 0.0 Volts\nLOADPCT : 20.0 Percent\nNOMPOWER : 640 Watts").unwrap();
        assert_eq!(d["line"], 0.);
        assert_eq!(d["watts"], 128.);
        assert_eq!(d["label"], "Low battery");
        for status in ["COMMLOST", "SLAVE_DOWN", "SLAVE SLAVEDOWN"] {
            assert!(parse(&format!("STATUS : {status}\nBATTV : 27")).is_err());
        }
        assert!(parse("STATUS : ONLINE\nLOADPCT : 12").unwrap()["watts"].is_null());
    }
}
