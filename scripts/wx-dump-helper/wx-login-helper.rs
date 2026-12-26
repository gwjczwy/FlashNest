//! Helper for FlashNest's browser-mediated QR login.
//!
//! Modes:
//!   wx-login-helper device
//!     Acquires/loads the independent OLA device identity, opens the native
//!     WSS subscription and keeps heartbeating. Prints one JSON line on stdout
//!     with guid/qimei36 for the local browser window, then serves until killed.
//!   wx-login-helper finalize <new-session.json> <store-dir>
//!     Redeems fresh browser OAuth cookies into a saved wx-dump account
//!     (check_login -> login_buffer -> ManualAuth -> fresh launch_buffer -> save).
//!     Unlike native_qr_session it also works when re-logging into a non-empty store.

use std::io::Write as _;
use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Value};
use wx_dump_remote::session::UalCredentials;
use wx_dump_remote::{Account, AccountState, Store};

fn field(value: &Value, name: &str) -> String {
    value.get(name).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn step(name: &str, extra: Value) {
    println!("{}", json!({"stage": name, "ok": true, "details": extra}));
    let _ = std::io::stdout().flush();
}

fn run_device() -> Result<(), Box<dyn std::error::Error>> {
    let identity = wx_dump_remote::qimei::acquire_login_identity()?;
    let subscription =
        wx_dump_remote::appstore_device::DeviceSubscription::connect(&identity)?;
    println!(
        "{}",
        json!({"ready": true, "guid": identity.guid, "qimei36": identity.qimei36})
    );
    let _ = std::io::stdout().flush();
    loop {
        std::thread::sleep(Duration::from_secs(5));
        subscription.ensure_ready()?;
    }
}

fn run_finalize() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(2).collect();
    if args.len() != 2 {
        return Err("usage: wx-login-helper finalize <new-session.json> <store-dir>".into());
    }
    let input: Value = serde_json::from_slice(&std::fs::read(&args[0])?)?;
    let source = field(&input, "source");
    if source != "new native QR authorization"
        && source != "new standalone browser QR authorization"
    {
        return Err("input is not a newly authorized QR session".into());
    }
    let user = &input["userInfo"];
    let native_cookies = input["cookies"].as_array().ok_or("cookie jar missing")?;
    let jar: Vec<wx_dump_remote::cookiejar::Cookie> = native_cookies
        .iter()
        .enumerate()
        .map(|(seq, c)| {
            let domain = field(c, "domain");
            let expires = c["expires"].as_f64().unwrap_or(-1.0);
            wx_dump_remote::cookiejar::Cookie {
                name: field(c, "name"),
                value: field(c, "value"),
                domain: domain.trim_start_matches('.').to_owned(),
                path: field(c, "path"),
                secure: c["secure"].as_bool().unwrap_or(false),
                host_only: !domain.starts_with('.'),
                quoted: false,
                persistent: expires > 0.0,
                expires_at: expires.max(0.0) as i64,
                seq: seq as u64,
            }
        })
        .collect();
    let now = wx_dump_remote::store::now();
    let mut credentials = UalCredentials {
        access_token: field(user, "accessToken"),
        open_id: field(user, "openId"),
        refresh_token: field(user, "refreshToken"),
        login_type: field(user, "loginType"),
        scope: field(user, "scope"),
        refreshed_at: now,
        expires_at: user["expireTime"].as_i64().unwrap_or_default(),
        cookies: wx_dump_remote::cookiejar::cookies_for(
            &jar,
            "https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_check_login",
        ),
        ..UalCredentials::default()
    };
    if credentials.login_type != "WX"
        || credentials.access_token.is_empty()
        || credentials.open_id.is_empty()
    {
        return Err("browser QR credentials are incomplete".into());
    }
    let store = Store::at(PathBuf::from(&args[1]))?;
    step(
        "fresh-credentials-loaded",
        json!({"cookieCount": credentials.cookies.len()}),
    );
    wx_dump_remote::ual::check_login(&mut credentials)?;
    step("oauth-check-login", json!({}));
    let profile = wx_dump_remote::ual::user_profile(&credentials).ok();
    let auth_buffer = wx_dump_remote::ual::login_buffer("default", &credentials)?;
    step(
        "login-buffer",
        json!({"bufferLength": auth_buffer.len()}),
    );
    let outcome = wx_dump_remote::ilink::auth::manual_auth(&auth_buffer, "default")?;
    let mut session = outcome.session;
    if !session.is_usable() {
        return Err("ManualAuth did not establish a usable iLink session".into());
    }
    step("manual-auth", json!({"sessionUsable": true}));
    let launch_buffer = wx_dump_remote::ual::login_buffer("default", &credentials)?;
    step(
        "fresh-launch-buffer",
        json!({"bufferLength": launch_buffer.len()}),
    );
    let openid = credentials.open_id.clone();
    session.ual = Some(credentials);
    session.login_buffer = auth_buffer;
    session.launch_buffer = launch_buffer;
    let nick_name = wx_dump_remote::clean_nick(
        profile
            .as_ref()
            .map(|p| p.nick_name.as_str())
            .unwrap_or(""),
    );
    store.save_account(Account {
        nick_name: nick_name.clone(),
        avatar: profile.map(|p| p.avatar).unwrap_or_default(),
        state: AccountState::Online,
        openid: Some(openid.clone()),
        device: "default".to_owned(),
        last_refresh_at: now,
        updated_at: now,
        session: Some(session),
    })?;
    step(
        "account-saved",
        json!({"openid": openid, "nick_name": nick_name}),
    );
    Ok(())
}

fn main() {
    let mode = std::env::args().nth(1).unwrap_or_default();
    let result = match mode.as_str() {
        "device" => run_device(),
        "finalize" => run_finalize(),
        _ => Err("unknown mode (expected device or finalize)".into()),
    };
    if let Err(error) = result {
        let msg = format!("{}", error);
        eprintln!("{}", json!({"ok": false, "error": msg}));
        println!("{}", json!({"ok": false, "error": msg}));
        let _ = std::io::stdout().flush();
        std::process::exit(1);
    }
}
