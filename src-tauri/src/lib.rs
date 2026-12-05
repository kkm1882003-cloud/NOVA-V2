use keyring::Entry;

#[cfg(all(
    feature = "gesture-web-tab-spike",
    any(target_os = "windows", target_os = "macos", target_os = "linux")
))]
mod gesture_web_tab;

const KEYRING_SERVICE: &str = "nova-ai";
const KEYRING_USER: &str = "gemini-api-key";

#[tauri::command]
fn save_api_key(key: String) -> Result<(), String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())?;
    entry.set_password(&key).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_api_key() -> Result<Option<String>, String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn delete_api_key() -> Result<(), String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().setup(|app| {
        if cfg!(debug_assertions) {
            app.handle().plugin(
                tauri_plugin_log::Builder::default()
                    .level(log::LevelFilter::Info)
                    .build(),
            )?;
        }
        Ok(())
    });

    #[cfg(all(
        feature = "gesture-web-tab-spike",
        any(target_os = "windows", target_os = "macos", target_os = "linux")
    ))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        save_api_key,
        get_api_key,
        delete_api_key,
        gesture_web_tab::open_gesture_web_tab,
        gesture_web_tab::send_gesture_web_tab_input,
        gesture_web_tab::close_gesture_web_tab
    ]);

    #[cfg(not(all(
        feature = "gesture-web-tab-spike",
        any(target_os = "windows", target_os = "macos", target_os = "linux")
    )))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        save_api_key,
        get_api_key,
        delete_api_key
    ]);

    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
