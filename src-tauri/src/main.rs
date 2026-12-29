#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod model;
mod storage;
use model::*;
use storage::*;
use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let home = app.path().app_local_data_dir()?;
            #[cfg(debug_assertions)]
            let home = std::env::var_os("DRAFTN_TEST_HOME")
                .map(std::path::PathBuf::from)
                .unwrap_or(home);
            app.manage(Store::new(home));
            app.manage(Requests::default());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                for p in paths {
                    if p.is_file() {
                        window.state::<Store>().grant(p)
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_record,
            put_record,
            claim_draft,
            drafts,
            load_doc,
            file_version,
            save_doc,
            initial_file,
            pick,
            project_files,
            reference,
            image_url,
            add_image,
            credential,
            cancel,
            model_request
        ])
        .run(tauri::generate_context!())
        .expect("不能启动 Draft[n]");
}
