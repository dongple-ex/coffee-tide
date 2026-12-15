use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::Path,
    process::{ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};
use tokio::sync::oneshot;

type Reply = Result<Value, String>;
type Requests = HashMap<u64, oneshot::Sender<Reply>>;

#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum Event {
    Ready { value: Ready },
    State { value: Value },
    Show,
    Restore,
    Window { id: u64, value: WindowRequest },
    Failed { value: String },
    #[serde(skip)]
    Exited,
}

#[derive(Deserialize)]
pub struct Ready {
    pub position: Option<crate::Position>,
    pub state: Value,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum WindowRequest {
    Minimize { marker: String },
    Restore,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Message {
    Event(Event),
    Reply { id: u64, value: Option<Value>, error: Option<String> },
}

pub struct Worker {
    input: Mutex<Option<ChildStdin>>,
    pending: Mutex<Requests>,
    next: AtomicU64,
}

impl Worker {
    pub fn start(
        runtime: &Path,
        origin: &str,
        data: &Path,
        legacy: &Path,
        smoke: bool,
        mut on_event: impl FnMut(Event) + Send + 'static,
    ) -> io::Result<Arc<Self>> {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let mut command = Command::new(runtime.join("node.exe"));
        command
            .arg(runtime.join("tauri-runtime.cjs"))
            .arg(origin)
            .arg(data)
            .arg(legacy)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW);
        if smoke {
            command.arg("--smoke-test");
        }
        let mut child = command.spawn()?;
        let output = child.stdout.take().expect("worker stdout is piped");
        let worker = Arc::new(Self {
            input: Mutex::new(child.stdin.take()),
            pending: Mutex::default(),
            next: AtomicU64::new(1),
        });
        let connection = Arc::clone(&worker);
        thread::Builder::new().name("barista-worker".into()).spawn(move || {
            for line in BufReader::new(output).lines() {
                let Ok(line) = line else { break };
                match serde_json::from_str(&line) {
                    Ok(Message::Event(event)) => on_event(event),
                    Ok(Message::Reply { id, value, error }) => {
                        if let Some(reply) = connection.pending.lock().unwrap().remove(&id) {
                            let result = error.map_or_else(|| Ok(value.unwrap_or(Value::Null)), Err);
                            let _ = reply.send(result);
                        }
                    }
                    Err(_) => eprintln!("Received an invalid Barista worker message"),
                }
            }
            connection.close();
            let _ = child.wait();
            on_event(Event::Exited);
        })?;
        Ok(worker)
    }

    fn write(&self, message: &Value) -> Result<(), String> {
        let mut input = self.input.lock().unwrap();
        let pipe = input.as_mut().ok_or("바리스타 연결 모듈이 종료되었습니다.")?;
        writeln!(pipe, "{message}").map_err(|_| "바리스타 연결 모듈에 요청을 보내지 못했습니다.".into())
    }

    pub fn notify(&self, name: &str, value: Value) -> Result<(), String> {
        self.write(&json!({ "name": name, "value": value }))
    }

    pub fn window_result(&self, id: u64, ok: bool) -> Result<(), String> {
        self.write(&json!({ "id": id, "name": "windowResult", "value": ok }))
    }

    pub async fn request(&self, name: &str, value: Value) -> Reply {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, sender);
        let _request = PendingRequest { id, requests: &self.pending };
        self.write(&json!({ "id": id, "name": name, "value": value }))?;
        match tokio::time::timeout(Duration::from_secs(190), receiver).await {
            Ok(Ok(reply)) => reply,
            Ok(Err(_)) => Err("바리스타 연결 모듈이 종료되었습니다.".into()),
            Err(_) => Err("바리스타 연결 모듈의 응답 시간이 지났습니다.".into()),
        }
    }

    pub fn close(&self) {
        self.input.lock().unwrap().take();
        self.pending.lock().unwrap().clear();
    }
}

struct PendingRequest<'a> {
    id: u64,
    requests: &'a Mutex<Requests>,
}

impl Drop for PendingRequest<'_> {
    fn drop(&mut self) {
        self.requests.lock().unwrap().remove(&self.id);
    }
}
