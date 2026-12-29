use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::State;
use uuid::Uuid;

pub type Answer<T> = Result<T, String>;
pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub const LIMIT: u64 = 32 * 1024 * 1024;

pub struct Store {
    pub home: PathBuf,
    pub files: Mutex<HashSet<PathBuf>>,
    pub projects: Mutex<HashSet<PathBuf>>,
}
impl Store {
    pub fn new(home: PathBuf) -> Self {
        Self {
            home,
            files: Mutex::default(),
            projects: Mutex::default(),
        }
    }
    pub fn grant(&self, path: &Path) {
        self.files.lock().unwrap().insert(path.to_path_buf());
    }
    pub fn check(&self, path: &Path) -> Answer<()> {
        if self.files.lock().unwrap().contains(path) {
            Ok(())
        } else {
            Err("请先通过文件选择器打开该文件".into())
        }
    }
    pub fn root(&self, project: &Path) -> Answer<()> {
        if self.projects.lock().unwrap().contains(project) {
            Ok(())
        } else {
            Err("请先选择项目文件夹".into())
        }
    }
    pub fn local(&self) -> Answer<Connection> {
        db(&self.home)
    }
}
fn db(path: &Path) -> Answer<Connection> {
    fs::create_dir_all(path).map_err(err)?;
    let file = path.join("project.db");
    if path.is_symlink() || file.is_symlink() {
        return Err("无法将记录写入链接目录".into());
    }
    let conn = Connection::open(file).map_err(err)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, data TEXT NOT NULL);",
    )
    .map_err(err)?;
    Ok(conn)
}
pub fn read(conn: &Connection, id: &str) -> Answer<Option<String>> {
    conn.query_row("SELECT data FROM entries WHERE id=?1", [id], |r| r.get(0))
        .optional()
        .map_err(err)
}
pub fn write(conn: &Connection, id: &str, data: Option<&str>) -> Answer<()> {
    match data {
        Some(d) => conn.execute(
            "INSERT OR REPLACE INTO entries(id,data) VALUES (?1,?2)",
            params![id, d],
        ),
        None => conn.execute("DELETE FROM entries WHERE id=?1", [id]),
    }
    .map(|_| ())
    .map_err(err)
}

// The read and comparison must be part of one statement across desktop processes.
fn write_review(conn: &Connection, id: &str, data: &str, expected: Option<&str>) -> Answer<()> {
    let changed = match expected {
        Some(old) => conn.execute(
            "UPDATE entries SET data=?2 WHERE id=?1 AND data=?3",
            params![id, data, old],
        ),
        None => conn.execute(
            "INSERT INTO entries(id,data) VALUES (?1,?2) ON CONFLICT(id) DO NOTHING",
            params![id, data],
        ),
    }
    .map_err(err)?;
    if changed == 0 {
        return Err("REVIEW_CONFLICT".into());
    }
    Ok(())
}

fn record(store: &Store, project: Option<PathBuf>, id: &str) -> Answer<Connection> {
    if !matches!(id, "settings") && !id.starts_with("draft:") && !id.starts_with("review:") {
        return Err("无效记录".into());
    }
    if let Some(root) = project {
        store.root(&root)?;
        if !id.starts_with("review:") {
            return Err("仅审阅记录可写入项目".into());
        }
        db(&root.join(".draftn"))
    } else {
        store.local()
    }
}

#[tauri::command]
pub fn get_record(
    store: State<Store>,
    project: Option<PathBuf>,
    id: String,
) -> Answer<Option<String>> {
    if let Some(root) = &project {
        store.root(root)?;
        if !root.join(".draftn/project.db").try_exists().map_err(err)? {
            return Ok(None);
        }
    }
    read(&record(&store, project, &id)?, &id)
}
#[tauri::command]
pub fn put_record(
    store: State<Store>,
    project: Option<PathBuf>,
    id: String,
    data: Option<String>,
    expected: Option<String>,
) -> Answer<()> {
    let conn = record(&store, project, &id)?;
    if id.starts_with("review:") {
        return write_review(
            &conn,
            &id,
            data.as_deref().ok_or("缺少审阅记录")?,
            expected.as_deref(),
        );
    }
    write(&conn, &id, data.as_deref())
}
fn move_draft(conn: &Connection, id: &str, expected: &str, next_id: Option<&str>) -> Answer<bool> {
    // Claim and rename the recovery in one statement, without a gap before the next autosave.
    let key = format!("draft:{id}");
    let changed = match next_id {
        Some(next) => conn.execute(
            "UPDATE entries SET id='draft:'||?3, data=json_set(data,'$.id',?3)
             WHERE id=?1 AND data=?2",
            params![key, expected, next],
        ),
        None => conn.execute(
            "DELETE FROM entries WHERE id=?1 AND data=?2",
            params![key, expected],
        ),
    }
    .map_err(err)?;
    Ok(changed == 1)
}
#[tauri::command]
pub fn claim_draft(
    store: State<Store>,
    id: String,
    expected: String,
    next_id: Option<String>,
) -> Answer<bool> {
    move_draft(&store.local()?, &id, &expected, next_id.as_deref())
}
#[tauri::command]
pub fn drafts(store: State<Store>) -> Answer<Vec<String>> {
    let conn = store.local()?;
    let mut query = conn
        .prepare("SELECT data FROM entries WHERE id LIKE 'draft:%' ORDER BY rowid DESC")
        .map_err(err)?;
    let rows = query
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    for raw in &rows {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) {
            if let Some(p) = value["path"].as_str() {
                store.grant(Path::new(p))
            }
        }
    }
    Ok(rows)
}

pub fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase()
}
pub fn bytes(path: &Path) -> Answer<Vec<u8>> {
    let m = path.metadata().map_err(err)?;
    if !m.is_file() || m.len() > LIMIT {
        return Err("请选择不超过 32 MB 的文件".into());
    }
    fs::read(path).map_err(err)
}
fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn version(path: &Path) -> Answer<Option<String>> {
    if !path.try_exists().map_err(err)? {
        return Ok(None);
    }
    Ok(Some(hash(&bytes(path)?)))
}

#[derive(Serialize)]
pub struct Document {
    text: String,
    bom: bool,
    version: String,
}
fn load(path: &Path) -> Answer<Document> {
    let buf = bytes(path)?;
    let version = hash(&buf);
    let bom = buf.starts_with(&[239, 187, 191]);
    let content = std::str::from_utf8(if bom { &buf[3..] } else { &buf })
        .map_err(|_| "请先将稿件转换为 UTF-8，原文件未修改")?;
    if content.contains('\0') {
        return Err("文件不是有效的纯文本".into());
    }
    Ok(Document {
        text: content.to_owned(),
        bom,
        version,
    })
}

#[tauri::command]
pub fn load_doc(store: State<Store>, path: PathBuf) -> Answer<Document> {
    store.check(&path)?;
    if !matches!(
        extension(&path).as_str(),
        "md" | "markdown" | "txt" | "mdown"
    ) {
        return Err("请选择 Markdown 或纯文本稿件".into());
    }
    load(&path)
}
#[tauri::command]
pub fn file_version(store: State<Store>, path: PathBuf) -> Answer<Option<String>> {
    store.check(&path)?;
    version(&path)
}

fn save(
    home: &Path,
    path: &Path,
    content: &str,
    bom: bool,
    expected: Option<String>,
) -> Answer<String> {
    if !matches!(
        extension(path).as_str(),
        "md" | "markdown" | "txt" | "mdown"
    ) {
        return Err("稿件请使用 .md、.markdown 或 .txt 扩展名".into());
    }
    if path.is_symlink() || path.metadata().is_ok_and(|m| m.permissions().readonly()) {
        return Err("原文件只读或是链接，请另存为".into());
    }
    let mut buf = Vec::with_capacity(content.len() + 3);
    if bom {
        buf.extend_from_slice(&[239, 187, 191])
    }
    buf.extend_from_slice(content.as_bytes());
    if buf.len() as u64 > LIMIT {
        return Err("稿件超过 32 MB，未写入原文件".into());
    }
    let mut tmp =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("无效保存目录")?).map_err(err)?;
    tmp.write_all(&buf).map_err(err)?;
    tmp.as_file().sync_all().map_err(err)?;
    // All windows sharing this profile must compare and replace as a single operation.
    // Locking the manuscript itself would lose the lock on atomic replacement.
    fs::create_dir_all(home).map_err(err)?;
    let guard = fs::File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(home.join("save.lock"))
        .map_err(err)?;
    guard.lock().map_err(err)?;
    if version(path)? != expected {
        return Err("CONFLICT".into());
    }
    if expected.is_none() {
        tmp.persist_noclobber(path).map_err(err)?;
    } else {
        tmp.persist(path).map_err(err)?;
    }
    drop(guard);
    Ok(hash(&buf))
}
#[tauri::command]
pub fn save_doc(
    store: State<Store>,
    path: PathBuf,
    content: String,
    bom: bool,
    expected: Option<String>,
) -> Answer<String> {
    store.check(&path)?;
    save(&store.home, &path, &content, bom, expected)
}

#[tauri::command]
pub fn initial_file(store: State<Store>) -> Option<PathBuf> {
    let path = std::env::args_os().nth(1).map(PathBuf::from)?;
    if !path.is_file() {
        return None;
    }
    store.grant(&path);
    Some(path)
}

#[tauri::command]
pub async fn pick(
    window: tauri::Window,
    store: State<'_, Store>,
    kind: String,
    name: Option<String>,
) -> Answer<Option<PathBuf>> {
    let dlg = rfd::AsyncFileDialog::new().set_parent(&window);
    let pick = match kind.as_str() {
        "project" => dlg.pick_folder().await,
        "save" => {
            dlg.add_filter("Markdown", &["md", "markdown", "txt"])
                .set_file_name(name.unwrap_or_else(|| "manuscript.md".into()))
                .save_file()
                .await
        }
        "open" => {
            dlg.add_filter("Markdown", &["md", "markdown", "mdown", "txt"])
                .pick_file()
                .await
        }
        "skill" => dlg.add_filter("SKILL.md", &["md"]).pick_file().await,
        "image" => {
            dlg.add_filter(
                "图片",
                &["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif"],
            )
            .pick_file()
            .await
        }
        "reference" => dlg.pick_file().await,
        _ => return Err("无效操作".into()),
    };
    let Some(file) = pick else { return Ok(None) };
    let path = file.path().to_owned();
    if kind == "project" {
        store.projects.lock().unwrap().insert(path.clone());
    } else {
        store.grant(&path)
    }
    Ok(Some(path))
}

pub fn safe_child(root: &Path, rel: &Path) -> Answer<PathBuf> {
    if rel.components().any(|c| {
        !matches!(
            c,
            std::path::Component::Normal(_) | std::path::Component::CurDir
        )
    }) || rel.to_string_lossy().contains(':')
    {
        return Err("仅允许读取授权目录内的相对路径".into());
    }
    let path = root.join(rel);
    if !path
        .canonicalize()
        .map_err(err)?
        .starts_with(root.canonicalize().map_err(err)?)
    {
        return Err("文件不在授权目录中".into());
    }
    Ok(path)
}
#[tauri::command]
pub fn project_files(store: State<Store>, root: PathBuf) -> Answer<Vec<PathBuf>> {
    store.root(&root)?;
    let mut list = vec![];
    let mut dirs = vec![root.clone()];
    while let Some(dir) = dirs.pop() {
        if let Ok(entries) = dir.read_dir() {
            for e in entries.flatten() {
                if list.len() >= 5000 {
                    return Ok(list);
                }
                let name = e.file_name();
                let s = name.to_string_lossy();
                if s.starts_with('.') || matches!(s.as_ref(), "node_modules" | "target" | "dist") {
                    continue;
                }
                let Ok(t) = e.file_type() else { continue };
                if t.is_dir() {
                    dirs.push(e.path())
                } else if t.is_file()
                    && matches!(
                        extension(&e.path()).as_str(),
                        "md" | "txt"
                            | "csv"
                            | "tsv"
                            | "pdf"
                            | "json"
                            | "bib"
                            | "tex"
                            | "py"
                            | "r"
                            | "rs"
                            | "js"
                            | "ts"
                            | "yaml"
                            | "log"
                            | "markdown"
                            | "ris"
                            | "xlsx"
                    )
                {
                    list.push(e.path().strip_prefix(&root).unwrap().to_path_buf())
                }
            }
        }
    }
    list.sort();
    Ok(list)
}

#[derive(Serialize)]
struct ReferenceSheet {
    name: String,
    first: u32,
    lines: Vec<String>,
}

fn reference_sheet(
    name: String,
    sheet: &calamine::Range<calamine::Data>,
) -> Option<ReferenceSheet> {
    // Calamine skips leading empty rows. Keep the original, one-based Excel coordinates.
    let first = sheet.start()?.0 + 1;
    let lines: Vec<_> = sheet
        .rows()
        .map(|row| {
            row.iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("\t")
        })
        .collect();
    if lines.iter().all(|s| s.trim().is_empty()) {
        return None;
    }
    Some(ReferenceSheet { name, first, lines })
}

fn read_workbook(data: &[u8], mut remaining: u64) -> Answer<Vec<ReferenceSheet>> {
    use calamine::{Cell, Data, DataRef, Range, Reader, Xlsx, XlsxError};
    let mut book = Xlsx::new(std::io::Cursor::new(data)).map_err(err)?;
    let mut sheets = Vec::new();
    let mut text_bytes = 0;
    for name in book.sheet_names() {
        let mut reader = match book.worksheet_cells_reader(&name) {
            Ok(reader) => reader,
            Err(XlsxError::NotAWorksheet(_)) => continue,
            Err(error) => return Err(err(error)),
        };
        // Bound the used rectangle before Calamine allocates its dense range.
        // A few cells separated by many blank rows can exceed the workbook limit.
        let mut cells = Vec::new();
        let (mut top, mut left, mut bottom, mut right) = (u32::MAX, u32::MAX, 0, 0);
        while let Some(cell) = reader.next_cell().map_err(err)? {
            if matches!(cell.get_value(), DataRef::Empty) {
                continue;
            }
            let (row, col) = cell.get_position();
            top = top.min(row);
            left = left.min(col);
            bottom = bottom.max(row);
            right = right.max(col);
            let area = (u64::from(bottom - top) + 1).saturating_mul(u64::from(right - left) + 1);
            let value = Data::from(cell.get_value().clone());
            if let Data::String(s) = &value {
                text_bytes += s.len() as u64;
            }
            if area > remaining || cells.len() as u64 >= remaining || text_bytes > LIMIT {
                return Err("工作表过大，请导出所需区域为 CSV".into());
            }
            cells.push(Cell::new((row, col), value));
        }
        let sheet = Range::from_sparse(cells);
        remaining -= (sheet.width() * sheet.height()) as u64;
        if let Some(sheet) = reference_sheet(name, &sheet) {
            sheets.push(sheet);
        }
    }
    if sheets.is_empty() {
        return Err("工作簿中没有可读取的数据".into());
    }
    Ok(sheets)
}

#[cfg(test)]
mod xtests {
    use super::{read_workbook, reference_sheet};
    use calamine::{Data, Range};

    #[test]
    fn reads_excel_coordinates_from_a_real_workbook_and_respects_the_cell_budget() {
        let data = include_bytes!("../../tests/fixtures/rows.xlsx");
        let rows = read_workbook(data, 12).unwrap();
        assert_eq!(rows[0].name, "Results");
        assert_eq!(rows[0].first, 5);
        assert_eq!(rows[0].lines[1], "PUBLIC_METHOD\tExcel row 6");
        assert_eq!(rows[0].lines[5], "PRIVATE_NOTE\tExcel row 10");
        assert!(read_workbook(data, 11).is_err());
    }

    #[test]
    fn preserves_worksheet_origin_and_gaps() {
        let mut cells = Range::new((4, 2), (9, 3));
        cells.set_value((4, 2), Data::String("Header".into()));
        cells.set_value((5, 2), Data::String("PUBLIC_METHOD".into()));
        cells.set_value((9, 3), Data::String("PRIVATE_NOTE".into()));
        let sheet = reference_sheet("Results".into(), &cells).unwrap();
        assert_eq!(sheet.first, 5);
        assert_eq!(sheet.lines.len(), 6);
        assert_eq!(sheet.lines[1], "PUBLIC_METHOD\t");
        assert!(sheet.lines[2].trim().is_empty());
        assert_eq!(sheet.lines[5], "\tPRIVATE_NOTE");
        assert!(reference_sheet("Empty".into(), &Range::empty()).is_none());
    }
}

#[tauri::command]
pub fn reference(store: State<Store>, path: PathBuf, project: Option<PathBuf>) -> Answer<String> {
    let path = if let Some(root) = project {
        store.root(&root)?;
        safe_child(&root, &path)?
    } else {
        store.check(&path)?;
        path
    };
    let data = bytes(&path)?;
    if extension(&path) == "xlsx" {
        let sheets = read_workbook(&data, 500_000)?;
        return serde_json::to_string(&sheets).map_err(err);
    }
    if extension(&path) == "pdf" {
        use base64::Engine;
        return Ok(base64::engine::general_purpose::STANDARD.encode(data));
    }
    if data.contains(&0) {
        return Err("需要可读取文字的文件".into());
    }
    String::from_utf8(data).map_err(|_| "暂时只支持 UTF-8 文本".to_string())
}

fn image_mime(ext: &str) -> Answer<&'static str> {
    match ext {
        "jpg" | "jpeg" => Ok("image/jpeg"),
        "png" => Ok("image/png"),
        "gif" => Ok("image/gif"),
        "webp" => Ok("image/webp"),
        "bmp" => Ok("image/bmp"),
        "avif" => Ok("image/avif"),
        _ => Err("不支持的图片格式".into()),
    }
}

#[tauri::command]
pub fn image_url(store: State<Store>, doc: Option<PathBuf>, relative: PathBuf) -> Answer<String> {
    use base64::Engine;
    let root = if let Some(p) = doc {
        store.check(&p)?;
        p.parent().ok_or("路径错误")?.to_owned()
    } else {
        store.home.join("pending")
    };
    let path = safe_child(&root, &relative)?;
    let mime = image_mime(&extension(&path))?;
    Ok(format!(
        "data:{};base64,{}",
        mime,
        base64::engine::general_purpose::STANDARD.encode(bytes(&path)?)
    ))
}
#[tauri::command]
pub fn add_image(
    store: State<Store>,
    doc: Option<PathBuf>,
    source: Option<PathBuf>,
    data: Option<String>,
    ext: String,
) -> Answer<String> {
    copy_image(&store, doc, source, data, ext)
}

fn copy_image(
    store: &Store,
    doc: Option<PathBuf>,
    source: Option<PathBuf>,
    data: Option<String>,
    ext: String,
) -> Answer<String> {
    use base64::Engine;
    image_mime(&ext)?;
    let buf = if let Some(p) = source {
        store.check(&p)?;
        if extension(&p) != ext {
            return Err("图片类型错误".into());
        }
        bytes(&p)?
    } else {
        base64::engine::general_purpose::STANDARD
            .decode(data.ok_or("没有图片")?)
            .map_err(err)?
    };
    if buf.len() as u64 > LIMIT {
        return Err("图片超过 32 MB".into());
    }
    let (root, folder) = if let Some(p) = doc {
        store.check(&p)?;
        (
            p.parent().ok_or("路径错误")?.to_owned(),
            format!("{}.assets", p.file_stem().unwrap().to_string_lossy()),
        )
    } else {
        (store.home.join("pending"), "draft.assets".to_string())
    };
    let dir = root.join(&folder);
    fs::create_dir_all(&dir).map_err(err)?;
    safe_child(&root, Path::new(&folder))?;
    let name = format!(
        "figure-{}.{}",
        &Uuid::new_v4().simple().to_string()[..12],
        ext
    );
    let mut file = fs::File::create_new(dir.join(&name)).map_err(err)?;
    file.write_all(&buf).map_err(err)?;
    Ok(format!("{folder}/{name}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovery_claim_and_discard_are_atomic_across_windows() {
        let home = tempfile::tempdir().unwrap();
        let a = db(home.path()).unwrap();
        let b = db(home.path()).unwrap();
        let source = r#"{"id":"old","text":"草稿\n![](draft.assets/a.png)","path":null}"#;
        write(&a, "draft:old", Some(source)).unwrap();
        assert!(move_draft(&a, "old", source, Some("one")).unwrap());
        assert!(!move_draft(&b, "old", source, Some("two")).unwrap());
        assert!(!move_draft(&b, "old", source, None).unwrap());
        assert_eq!(read(&a, "draft:old").unwrap(), None);
        let moved = read(&a, "draft:one").unwrap().unwrap();
        assert_eq!(moved, source.replace("old", "one"));
        let edited = moved.replace("草稿", "改稿");
        write(&a, "draft:one", Some(&edited)).unwrap();
        assert!(!move_draft(&b, "one", &moved, None).unwrap());
        assert!(!move_draft(&b, "one", &moved, Some("two")).unwrap());
        assert_eq!(read(&b, "draft:one").unwrap().unwrap(), edited);
        write(&b, "draft:two", Some("another")).unwrap();
        assert!(move_draft(&a, "one", &edited, Some("two")).is_err());
        assert_eq!(read(&a, "draft:one").unwrap().unwrap(), edited);
        assert!(move_draft(&a, "one", &edited, None).unwrap());
        assert_eq!(read(&a, "draft:one").unwrap(), None);
    }
    #[test]
    fn simultaneous_reviews_must_match_the_snapshot_the_editor_read() {
        let root = tempfile::tempdir().unwrap();
        let a = db(root.path()).unwrap();
        let b = db(root.path()).unwrap();
        let id = "review:paper";
        write_review(&a, id, "initial", None).unwrap();
        assert!(write_review(&b, id, "stale", None).is_err());
        write_review(&a, id, "first", Some("initial")).unwrap();
        assert_eq!(
            write_review(&b, id, "second", Some("initial")).unwrap_err(),
            "REVIEW_CONFLICT"
        );
        assert_eq!(read(&b, id).unwrap().as_deref(), Some("first"));
        write_review(&b, id, "both", Some("first")).unwrap();
        assert_eq!(read(&a, id).unwrap().as_deref(), Some("both"));
    }
    #[test]
    fn only_one_writer_can_replace_a_given_disk_version() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("并行保存.md");
        let original = "a".repeat(1_000_000);
        fs::write(&path, &original).unwrap();
        let expected = version(&path).unwrap();
        let at_save = std::sync::Barrier::new(2);
        let write = |author: &str| {
            let body = format!("{original} {author}");
            at_save.wait();
            save(home.path(), &path, &body, false, expected.clone())
        };
        let (one, two) = std::thread::scope(|scope| {
            let a = scope.spawn(|| write("甲"));
            let b = write("乙");
            (a.join().unwrap(), b)
        });
        let (saved, conflict, author) = if one.is_ok() {
            (one, two, "甲")
        } else {
            (two, one, "乙")
        };
        assert_eq!(conflict.unwrap_err(), "CONFLICT");
        let file = load(&path).unwrap();
        assert_eq!(file.version, saved.unwrap());
        assert!(file.text.ends_with(author));
    }
    #[test]
    fn failed_writes_preserve_the_document_and_previous_review() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.md");
        let version = save(dir.path(), &path, "original", false, None).unwrap();
        let previous = fs::metadata(&path).unwrap().permissions();
        let mut locked = previous.clone();
        locked.set_readonly(true);
        fs::set_permissions(&path, locked).unwrap();
        let result = save(dir.path(), &path, "overwrite", false, Some(version));
        fs::set_permissions(&path, previous).unwrap();
        assert!(result.unwrap_err().contains("只读"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        let conn = db(dir.path()).unwrap();
        write(&conn, "review:old", Some("original")).unwrap();
        conn.execute_batch("PRAGMA query_only = ON;").unwrap();
        assert!(write(&conn, "review:old", Some("new")).is_err());
        assert_eq!(
            read(&conn, "review:old").unwrap().as_deref(),
            Some("original")
        );
    }

    #[test]
    fn pasted_and_same_named_drops_survive_moving_the_manuscript() {
        use base64::Engine;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let s = Store::new(root.join("local"));
        let doc = root.join("manuscript.md");
        s.grant(&doc);
        let staged = copy_image(&s, None, None, Some("YQ==".into()), "png".into()).unwrap();
        let bytes = fs::read(s.home.join("pending").join(&staged)).unwrap();
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        let mut images =
            vec![copy_image(&s, Some(doc.clone()), None, Some(data), "png".into()).unwrap()];
        for suffix in ["b", "c"] {
            fs::create_dir(root.join(suffix)).unwrap();
            let original = root.join(suffix).join("image.png");
            fs::write(&original, suffix).unwrap();
            assert!(copy_image(
                &s,
                Some(doc.clone()),
                Some(original.clone()),
                None,
                "png".into()
            )
            .is_err());
            s.grant(&original);
            images.push(
                copy_image(
                    &s,
                    Some(doc.clone()),
                    Some(original.clone()),
                    None,
                    "png".into(),
                )
                .unwrap(),
            );
            assert_eq!(fs::read_to_string(original).unwrap(), suffix);
        }
        let other = root.join("copy");
        fs::create_dir_all(other.join("manuscript.assets")).unwrap();
        let content = images
            .iter()
            .map(|p| format!("![]({p})"))
            .collect::<Vec<_>>()
            .join("\n");
        save(root, &doc, &content, false, None).unwrap();
        fs::copy(&doc, other.join("manuscript.md")).unwrap();
        for (p, expected) in images.iter().zip(["a", "b", "c"]) {
            assert!(p.starts_with("manuscript.assets/"));
            fs::copy(root.join(p), other.join(p)).unwrap();
            let target = safe_child(&other, Path::new(p)).unwrap();
            assert_eq!(fs::read_to_string(target).unwrap(), expected);
        }
        assert_eq!(load(&other.join("manuscript.md")).unwrap().text, content);
    }
    #[test]
    fn preserves_bom_and_refuses_external_changes() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("论文.md");
        let version = save(dir.path(), &p, "# Study\r\n\r\n原文", true, None).unwrap();
        let doc = load(&p).unwrap();
        assert!(doc.bom);
        assert_eq!(doc.text, "# Study\r\n\r\n原文");
        assert_eq!(version, doc.version);
        fs::write(&p, "其他版本").unwrap();
        assert_eq!(
            save(dir.path(), &p, "覆盖", true, Some(version)).unwrap_err(),
            "CONFLICT"
        );
        assert_eq!(fs::read_to_string(&p).unwrap(), "其他版本");
    }
    #[test]
    fn storage_is_scoped() {
        let tmp = tempfile::tempdir().unwrap();
        let s = Store::new(tmp.path().to_owned());
        assert!(record(&s, Some(tmp.path().to_owned()), "review:abc").is_err());
        assert!(safe_child(tmp.path(), Path::new("../file.txt")).is_err());
        let c = s.local().unwrap();
        write(&c, "draft:1", Some("ok")).unwrap();
        assert_eq!(read(&c, "draft:1").unwrap().as_deref(), Some("ok"));
        write(&c, "draft:1", None).unwrap();
        assert_eq!(read(&c, "draft:1").unwrap(), None);
    }
}
