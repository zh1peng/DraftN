use crate::storage::{err, Answer};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, State};
use tokio::sync::oneshot;
use windows_sys::Win32::Security::Credentials::*;

#[derive(Deserialize)]
pub struct Profile {
    id: String,
    url: String,
    model: String,
    stream: bool,
}
impl Profile {
    fn endpoint(&self) -> Answer<String> {
        let url = Url::parse(self.url.trim()).map_err(|_| "请填写完整的 API 地址")?;
        let local = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
        if !(url.scheme() == "https" || (local && url.scheme() == "http"))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("请使用 HTTPS 服务地址，密钥请单独填写。仅本机允许使用 HTTP".into());
        }
        Ok(url
            .as_str()
            .trim_end_matches('/')
            .trim_end_matches("/chat/completions")
            .to_string())
    }
    fn target(&self) -> Answer<Vec<u16>> {
        let id = format!("{}\n{}", self.id, self.endpoint()?);
        Ok(format!("DraftN/{:x}\0", Sha256::digest(id))
            .encode_utf16()
            .collect())
    }
    fn key(&self) -> Answer<String> {
        let target = self.target()?;
        let mut cred = std::ptr::null_mut();
        // Windows owns the returned CREDENTIALW, copy its blob before freeing it.
        unsafe {
            if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) == 0 {
                return Err("请先在设置中填写该地址的 API Key".into());
            }
            let data = std::slice::from_raw_parts(
                (*cred).CredentialBlob,
                (*cred).CredentialBlobSize as usize,
            )
            .to_vec();
            CredFree(cred.cast());
            String::from_utf8(data).map_err(|_| "请重新设置密钥".into())
        }
    }
}
#[tauri::command]
pub fn credential(profile: Profile, key: Option<String>) -> Answer<()> {
    let mut target = profile.target()?;
    if let Some(key) = key {
        let mut bytes = key.trim().as_bytes().to_vec();
        if bytes.is_empty() || bytes.len() > 2560 {
            return Err("请检查密钥长度".into());
        }
        let cred = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            CredentialBlobSize: bytes.len() as u32,
            CredentialBlob: bytes.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..unsafe { std::mem::zeroed() }
        };
        if unsafe { CredWriteW(&cred, 0) } == 0 {
            return Err("Windows 凭据管理器未能保存密钥".into());
        }
    } else if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
        let e = std::io::Error::last_os_error();
        if e.raw_os_error() != Some(1168) {
            return Err(err(e));
        }
    }
    Ok(())
}

#[derive(Default)]
pub struct Requests(Mutex<HashMap<String, oneshot::Sender<()>>>);
#[tauri::command]
pub fn cancel(requests: State<Requests>, id: String) {
    if let Some(tx) = requests.0.lock().unwrap().remove(&id) {
        let _ = tx.send(());
    }
}

fn network(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "连接超时，请稍后重试".into()
    } else {
        "无法连接服务，请检查地址和网络".into()
    }
}
fn status(code: u16) -> String {
    match code {
        401 | 403 => "认证失败，请检查 API Key 和模型权限".into(),
        429 => "服务限流或额度不足，请稍后手动重试".into(),
        404 => "找不到接口或模型，请核对地址和模型名".into(),
        400 | 422 => "服务未接受请求，请检查模型名、上下文长度和流式设置".into(),
        _ => format!("模型服务返回 HTTP {code}"),
    }
}

#[derive(Serialize, Deserialize)]
pub struct Message {
    role: String,
    content: String,
}
#[derive(Deserialize)]
pub struct Request {
    profile: Profile,
    kind: String,
    key: Option<String>,
    messages: Option<Vec<Message>>,
}
fn invalid() -> String {
    "模型返回格式异常，请检查接口兼容性".into()
}

fn consume_line(line: &[u8], text: &mut String, emit: &impl Fn(String)) -> Answer<bool> {
    let s = std::str::from_utf8(line).map_err(|_| invalid())?.trim();
    let Some(data) = s.strip_prefix("data:") else {
        return Ok(false);
    };
    if data.trim() == "[DONE]" {
        return Ok(true);
    }
    let event: Value = serde_json::from_str(data).map_err(|_| invalid())?;
    if !event["error"].is_null() {
        return Err(invalid());
    }
    let choice = &event["choices"][0];
    if let Some(part) = choice["delta"]["content"].as_str() {
        text.push_str(part);
        emit(part.to_owned());
    }
    if choice["finish_reason"] == "length" {
        return Err("模型输出超出长度，请缩小范围后重试".into());
    }
    Ok(choice["finish_reason"] == "stop")
}

// Tools can only use the immutable text already approved in the send dialog.
// Never accept file paths, disk commands or editor offsets from the provider.
fn source_for_call(sources: &[Value], args: &Value) -> Answer<Value> {
    let index = args
        .get("index")
        .and_then(Value::as_u64)
        .ok_or("资料编号无效")?;
    let source = sources
        .get(index as usize)
        .ok_or("请求的资料不在本次授权范围内")?;
    Ok(source.clone())
}

async fn review_tools(
    client: &Client,
    base: &str,
    key: &str,
    model: &str,
    messages: Vec<Message>,
    emit: &impl Fn(String),
) -> Answer<Value> {
    let mut messages = messages.into_iter().map(|m| json!(m)).collect::<Vec<_>>();
    let last = messages.last_mut().ok_or("缺少审阅任务")?;
    let mut body: Value =
        serde_json::from_str(last["content"].as_str().ok_or("缺少正文")?).map_err(|_| invalid())?;
    let sources = body["sources"]
        .take()
        .as_array()
        .cloned()
        .unwrap_or_default();
    body["sources"] = Value::Array(
        sources
            .iter()
            .enumerate()
            .map(|(i, v)| json!({"index":i,"name":v["name"],"range":v["range"]}))
            .collect(),
    );
    last["content"] = Value::String(body.to_string());
    let read = json!({"type":"function","function":{
        "name":"read_reference","description":"读取作者本轮已经选择的资料片段，index 为 sources 中的整数编号。",
        "parameters":{"type":"object","properties":{"index":{"type":"integer","minimum":0}},"required":["index"],"additionalProperties":false}
    }});
    let submit = json!({"type":"function","function":{
        "name":"submit_review","description":"将批注交给作者核对。只可定位到 targets 中的一处原句，不可修改原文。",
        "parameters":{"type":"object","properties":{"items":{"type":"array","items":{"type":"object","properties":{
            "id":{"type":"string"},"original":{"type":"string"},"reason":{"type":"string"}
        },"required":["id","original","reason"],"additionalProperties":false}}},"required":["items"],"additionalProperties":false}
    }});
    let mut used = std::collections::HashSet::new();
    for round in 0..3 {
        let mut tools = vec![submit.clone()];
        if round < 2 && used.len() < sources.len() {
            tools.push(read.clone());
        }
        let payload = json!({"model":model,"messages":messages,"stream":false,"tools":tools,"tool_choice":"auto"});
        let mut response = client
            .post(format!("{base}/chat/completions"))
            .bearer_auth(key.trim())
            .json(&payload)
            .send()
            .await
            .map_err(network)?;
        if !response.status().is_success() {
            return Err(status(response.status().as_u16()));
        }
        let mut buf = vec![];
        while let Some(part) = response.chunk().await.map_err(network)? {
            if buf.len() + part.len() > 2_000_000 {
                return Err("工具响应过长".into());
            }
            buf.extend_from_slice(&part);
        }
        let response: Value = serde_json::from_slice(&buf).map_err(|_| invalid())?;
        let choice = &response["choices"][0];
        if choice["finish_reason"] == "length" {
            return Err("审阅结果过长，请缩小范围".into());
        }
        let answer = &choice["message"];
        let Some(calls) = answer["tool_calls"].as_array().filter(|v| !v.is_empty()) else {
            return answer["content"]
                .as_str()
                .map(|v| Value::String(v.to_owned()))
                .ok_or_else(invalid);
        };
        if calls.len() > 20 {
            return Err("单次工具调用过多".into());
        }
        messages.push(json!({"role":"assistant","content":answer["content"],"tool_calls":calls}));
        for call in calls {
            let f = &call["function"];
            let input = f["arguments"].as_str().ok_or_else(invalid)?;
            let args: Value = serde_json::from_str(input).map_err(|_| invalid())?;
            match f["name"].as_str() {
                Some("submit_review") if calls.len() == 1 => {
                    return Ok(Value::String(input.into()))
                }
                Some("read_reference") if round < 2 => {
                    let source = source_for_call(&sources, &args)?;
                    let index = args["index"].as_u64().unwrap();
                    if !used.insert(index) {
                        return Err("同一资料被重复请求，已停止".into());
                    }
                    emit(format!(
                        "读取 {} · {}",
                        source["name"].as_str().unwrap_or("资料"),
                        source["range"].as_str().unwrap_or("已选范围")
                    ));
                    messages.push(json!({"role":"tool","tool_call_id":call["id"],"content":source.to_string()}));
                }
                _ => return Err("工具操作超出本轮授权或调用上限，已停止".into()),
            }
        }
    }
    Err("工具审阅未完成，请缩小范围".into())
}

async fn send(request: Request, emit: impl Fn(String)) -> Answer<Value> {
    let p = request.profile;
    let base = p.endpoint()?;
    let key = match request.key.filter(|s| !s.trim().is_empty()) {
        Some(k) => k,
        None => p.key()?,
    };
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(16))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(network)?;
    let list = request.kind == "models";
    let req = if list {
        client.get(format!("{base}/models"))
    } else {
        if p.model.trim().is_empty() {
            return Err("请先选择或填写模型名".into());
        }
        let messages = match request.kind.as_str() {
            "review" => {
                return review_tools(
                    &client,
                    &base,
                    &key,
                    &p.model,
                    request.messages.ok_or("缺少消息")?,
                    &emit,
                )
                .await
            }
            "test" => vec![Message {
                role: "user".into(),
                content: "Reply only with OK.".into(),
            }],
            "generate" => request.messages.ok_or("缺少消息")?,
            _ => return Err("未知操作".into()),
        };
        client
            .post(format!("{base}/chat/completions"))
            .json(&json!({"messages":messages,"model":p.model,"stream":p.stream}))
    };
    let mut resp = req.bearer_auth(key.trim()).send().await.map_err(network)?;
    if !resp.status().is_success() {
        return Err(status(resp.status().as_u16()));
    }
    let mut buf = Vec::new();
    let mut text = String::new();
    let mut total = 0;
    let mut streaming = false;
    let mut complete = false;
    while let Some(chunk) = resp.chunk().await.map_err(network)? {
        total += chunk.len();
        if total > 8 * 1024 * 1024 {
            return Err("服务返回内容过大".into());
        }
        buf.extend_from_slice(&chunk);
        if !list
            && (streaming
                || buf.starts_with(b"data:")
                || buf.starts_with(b":")
                || buf.starts_with(b"event:"))
        {
            streaming = true;
            while let Some(i) = buf.iter().position(|b| *b == b'\n') {
                complete |= consume_line(&buf[..i], &mut text, &emit)?;
                buf.drain(..=i);
            }
            if complete {
                break;
            }
        }
    }
    if streaming {
        if !buf.is_empty() && !complete {
            complete = consume_line(&buf, &mut text, &emit)?
        }
        if !complete {
            return Err("流式响应中断，结果未应用".into());
        }
    } else {
        let response: Value = serde_json::from_slice(&buf).map_err(|_| invalid())?;
        if list {
            let models = response["data"]
                .as_array()
                .ok_or_else(invalid)?
                .iter()
                .filter_map(|v| v["id"].as_str())
                .collect::<Vec<_>>();
            if models.is_empty() {
                return Err("未获取到模型，请手动填写模型名".into());
            }
            return Ok(json!(models));
        }
        let choice = &response["choices"][0];
        if choice["finish_reason"] == "length" {
            return Err("模型输出超出长度，请缩小范围后重试".into());
        }
        text = choice["message"]["content"]
            .as_str()
            .ok_or_else(invalid)?
            .to_owned();
    }
    if text.trim().is_empty() {
        return Err("模型没有返回文本，请检查所选模型".into());
    }
    Ok(Value::String(text))
}

#[tauri::command]
pub async fn model_request(
    requests: State<'_, Requests>,
    id: String,
    request: Request,
    stream: Channel<String>,
) -> Answer<Value> {
    let (tx, rx) = oneshot::channel();
    requests.0.lock().unwrap().insert(id.clone(), tx);
    let result = tokio::select! {
        _=rx=>Err("已停止".into()),
        output=send(request,|part|{let _=stream.send(part);})=>output
    };
    requests.0.lock().unwrap().remove(&id);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tool_scope() {
        let sources = vec![json!({"name":"methods.md","content":"selected only"})];
        assert_eq!(
            source_for_call(&sources, &json!({"index":0})).unwrap(),
            sources[0]
        );
        assert!(source_for_call(&sources, &json!({"index":1})).is_err());
        assert!(source_for_call(&sources, &json!({"path":"../other.md"})).is_err());
    }
    #[test]
    fn endpoint_and_vault_separation() {
        let mut p = Profile {
            id: "1".into(),
            url: "https://example.org/v1/chat/completions".into(),
            model: "x".into(),
            stream: true,
        };
        assert_eq!(p.endpoint().unwrap(), "https://example.org/v1");
        let before = p.target().unwrap();
        p.url = "https://other.example/v1".into();
        assert_ne!(before, p.target().unwrap());
        p.url = "http://example.org".into();
        assert!(p.endpoint().is_err());
    }
    #[test]
    fn stream_ends_explicitly() {
        let mut text = String::new();
        assert!(!consume_line(
            "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}".as_bytes(),
            &mut text,
            &|_| {}
        )
        .unwrap());
        assert_eq!(text, "你好");
        assert!(consume_line(b"data: [DONE]", &mut text, &|_| {}).unwrap());
        assert!(consume_line(b"data: nonsense", &mut text, &|_| {}).is_err());
    }
}
