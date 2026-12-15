const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { deviceTarget } = require('./work-device.cjs');

const interval = 300000;
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const exact = (value, fields) => value && !Array.isArray(value) && typeof value === 'object' &&
  Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k));
const invalid = message => Object.assign(new Error(message || 'Telegram 연결과 PC 수신 상태를 확인해 주세요.'), { status: 409 });
const stop = () => Object.assign(invalid(), { stopChannel: true });

function validate(input) {
  const { deviceId, generation, alias, revision, monthlyLimit, local } = input;
  if (!exact(input, ['action', 'deviceId', 'generation', 'alias', 'revision', 'monthlyLimit', 'local']) ||
      input.action !== 'enable' || !deviceTarget({ deviceId, generation }) || !positive(revision) ||
      !positive(monthlyLimit) || monthlyLimit < 8 || monthlyLimit > 1000000 || typeof local !== 'boolean' ||
      typeof alias !== 'string' || !alias.trim() || alias.length > 60 || /[\p{Cc}\p{Cf}]/u.test(alias)) { throw invalid(); }
}

function fileIdentity(file) {
  if (!path.isAbsolute(file) || !/\.(md|txt)$/i.test(file) || path.resolve(file) !== file ||
      (process.platform === 'win32' && !/^[a-z]:\\[^:]+$/i.test(file))) { throw invalid(); }
  for (let part = file; part !== path.dirname(part); part = path.dirname(part)) {
    if (fs.lstatSync(part).isSymbolicLink()) { throw invalid(); }
  }
  if (fs.realpathSync.native(file) !== file) { throw invalid(); }
  return fingerprint(fs.statSync(file, { bigint: true }));
}

function fingerprint(stat) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.ino === 0n || stat.size > 262144n) { throw invalid(); }
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function measure(source, kind) {
  const unknown = { count: null, changedAt: null };
  if (!source) { return unknown; }
  const { file, fingerprint: expected } = source;
  try {
    if (fileIdentity(file) !== expected) { return unknown; }
    const fd = fs.openSync(file, 'r');
    try {
      const stat = fs.fstatSync(fd, { bigint: true });
      if (fingerprint(stat) !== expected || fileIdentity(file) !== expected) { return unknown; }
      const data = Buffer.alloc(Number(stat.size));
      if (fs.readSync(fd, data, 0, data.length, 0) !== data.length || data.includes(0)) { return unknown; }
      const changedAt = fs.fstatSync(fd).mtime.toISOString();
      const after = fs.fstatSync(fd, { bigint: true });
      if (stat.mtimeNs !== after.mtimeNs || stat.ctimeNs !== after.ctimeNs || expected !== fileIdentity(file)) { return unknown; }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
      const pattern = kind === 'open' ? /^[ \t]*- \[ \](?:[ \t]|$)/gm : /^[ \t]*- \[x\](?:[ \t]|$)/gim;
      const count = kind === 'changed' ? null : (text.match(pattern) ?? []).length;
      return { count, changedAt };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return unknown;
  }
}

function atomicWrite(file, data) {
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function createWorkChannel({ origin, directory, workDevice, safeStorage, showDialog, chooseFile, openTray }) {
  const file = path.join(directory, 'work-channel-' + createHash('sha256').update(origin).digest('hex'));
  const configFile = file + '.bin';
  const usageFile = file + '.json';
  let active, closed = false, pending = false;
  function usage() {
    const month = new Date().toISOString().slice(0, 7);
    const fresh = { month, used: 0 };
    if (!fs.existsSync(usageFile)) {
      if (fs.existsSync(configFile)) { throw stop(); }
      return fresh;
    }
    const record = JSON.parse(fs.readFileSync(usageFile, 'utf8'));
    if (typeof record?.month !== 'string' || !/^\d{4}-\d\d$/.test(record.month) || record.month > month ||
        !Number.isSafeInteger(record.used) || record.used < 0) { throw stop(); }
    return record.month === month ? record : fresh;
  }

  function debit(current, route) {
    if (active !== current || closed) { throw stop(); }
    try {
      const row = usage();
      if (row.used >= current.monthlyLimit) { throw stop(); }
      row.used++;
      row[route] = (row[route] ?? 0) + 1;
      atomicWrite(usageFile, JSON.stringify(row));
      current.used = row.used;
    } catch {
      throw stop();
    }
  }

  function status() {
    if (!active) { return { enabled: false }; }
    const { revision, local, used, lastSeen, monthlyLimit, warning } = active;
    return { enabled: true, revision, local, used, lastSeen, warning: warning || used >= monthlyLimit * 0.8 };
  }

  function inform(current, message) {
    if (active !== current) { return; }
    const last = current.lastSeen ? new Date(current.lastSeen).toLocaleString('ko-KR') : '없음';
    current.tray.update('Telegram · ' + message + (status().warning ? ' · 한도 80% 이상' : ''), '최근 응답 ' + last);
  }

  function halt(remove) {
    const previous = active;
    active = undefined;
    if (previous) {
      clearTimeout(previous.timer);
      previous.controller.abort();
      previous.tray?.close();
    }
    if (remove) { fs.rmSync(configFile, { force: true }); }
  }

  async function confirm(title, message, detail, checkboxLabel, button, signal) {
    const result = await showDialog({ title: 'CoffeeTide · ' + title, message, detail, checkboxLabel, checkboxChecked: false,
      buttons: ['취소', button], defaultId: 0, cancelId: 0, signal });
    if (closed || signal.aborted || result?.response !== 1 || result.checkboxChecked !== true) {
      throw invalid('PC 확인을 취소했습니다.');
    }
  }

  async function pull(current) {
    const { revision, controller, deviceId, generation } = current;
    if (!current.post || Date.now() >= current.refreshAt) {
      current.refreshAt = Date.now() + 600000;
      current.post = await workDevice.openSession({ deviceId, generation }, controller.signal, route => debit(current, route));
    }
    const result = await current.post('pull', { revision });
    const scope = ['revision', 'monthlyLimit', 'alias', 'local', 'generation', 'deviceId'];
    if (active !== current || result?.enabled !== true || !Array.isArray(result.requests) || result.requests.length > 5 ||
        scope.some(key => Object.hasOwn(result, key) && result[key] !== current[key])) { throw stop(); }
    current.warning = result.warning === true;
    current.lastSeen = new Date().toISOString();
    const { requests } = result;
    const seen = new Set();
    let missing = false;
    for (const job of requests) {
      if (controller.signal.aborted || !uuid(job?.id) || seen.has(job.id) || !['open', 'done', 'changed'].includes(job.kind) ||
          typeof job.expiresAt !== 'string' || !(Date.parse(job.expiresAt) > Date.now())) { continue; }
      seen.add(job.id);
      const stats = measure(current.source, job.kind);
      if (!stats.changedAt) { missing = true; }
      if (active !== current || Date.parse(job.expiresAt) <= Date.now()) { continue; }
      const result = await current.post('result', { revision, id: job.id, ...stats });
      if (result?.ok !== true) { throw invalid(); }
    }
    inform(current, missing || !current.local ? 'PC 자료 없음' : '조회 준비됨');
    return result;
  }

  async function poll(current) {
    if (current.sharing) {
      current.timer = setTimeout(() => poll(current), interval);
      return;
    }
    current.polling = true;
    try {
      await pull(current);
    } catch (error) {
      if (active === current) {
        if (error?.stopChannel) { halt(true); return; }
        inform(current, '연결 확인 필요');
      }
    } finally {
      current.polling = false;
      if (active === current) {
        if (current.used >= current.monthlyLimit) { halt(true); }
        else { current.timer = setTimeout(() => poll(current), interval); }
      }
    }
  }

  async function share(input, signal) {
    const current = active;
    if (!current || current.sharing || current.polling || (input && (current.revision !== input.revision ||
        !exact(input, ['action', 'revision', 'runId', 'shareId']) || !uuid(input.runId) || !uuid(input.shareId)))) {
      throw invalid('PC 수신 설정과 공유할 결과를 확인해 주세요.');
    }
    current.sharing = true;
    const until = AbortSignal.any([current.controller.signal, signal, AbortSignal.timeout(120000)]);
    try {
      const { share: draft } = await pull(current);
      if (!uuid(draft?.runId) || !uuid(draft.shareId) || typeof draft.preview !== 'string' || !draft.preview.trim() ||
          draft.preview.length > 1200 || (input && (input.runId !== draft.runId || input.shareId !== draft.shareId))) {
        throw invalid('현재 공유할 수 있는 저장 결과가 없습니다.');
      }
      const { runId, shareId, preview } = draft;
      await confirm('Telegram 결과 공유', current.alias + ' · 연결된 본인 개인 채팅으로 보냅니다.',
        preview + '\n\n표시한 내용만 전송합니다. 파일과 원본 경로는 보내지 않습니다.',
        '저장된 결과와 보낼 문구를 확인했습니다.', '한 번 공유', until);
      if (active !== current || until.aborted) { throw invalid(); }
      const response = await current.post('share', { revision: current.revision, runId, shareId });
      if (typeof response?.state !== 'string') { throw invalid(); }
      inform(current, response.state === 'sent' ? '공유 접수 완료' : '공유 상태 확인 필요');
      return { state: response.state };
    } catch (issue) {
      if (active === current && issue?.stopChannel) { halt(true); }
      throw issue;
    } finally {
      current.sharing = false;
      if (active === current && current.used >= current.monthlyLimit) { halt(true); }
    }
  }

  function activate(config) {
    if (closed || config.origin !== origin || !safeStorage.isEncryptionAvailable()) { throw invalid(); }
    validate(config.settings);
    if (config.settings.local !== Boolean(config.source)) { throw invalid(); }
    const row = usage();
    if (row.used + 3 > config.settings.monthlyLimit) { throw stop(); }
    halt(false);
    const current = { ...config.settings, source: config.source, used: row.used, controller: new AbortController() };
    active = current;
    try {
      current.tray = openTray(action => {
        if (active !== current) { return; }
        if (action === 'pause') { halt(true); }
        if (action === 'share') {
          share(null, current.controller.signal).catch(() => inform(current, '공유 미완료 · 작업함 확인'));
        }
      }, () => {
        if (active === current) { halt(true); }
      });
      poll(current);
    } catch {
      halt(true);
      throw invalid();
    }
  }

  async function enable(data, signal) {
    validate(data);
    if (pending || closed || !safeStorage.isEncryptionAvailable()) { throw invalid(); }
    pending = true;
    try {
      const { alias, local, monthlyLimit } = data;
      const until = AbortSignal.any([signal, AbortSignal.timeout(240000)]);
      const scope = local ? '다음에 선택할 TXT 또는 Markdown 한 파일의 체크리스트 건수와 변경 시각을 개인 채팅에 회신합니다.'
        : 'PC 파일을 읽지 않습니다. 서버에서 허용한 집계만 회신합니다.';
      await confirm('Telegram PC 수신', alias + ' · 웹을 닫은 뒤에도 수신합니다.',
        origin + '\n' + scope + '\n5분마다 조회합니다. 월 통신 한도 ' + monthlyLimit + '회입니다. AI를 호출하지 않습니다.',
        '본인 개인 채팅과 허용한 조회 범위를 확인했습니다.', '수신 시작', until);
      let source = null;
      if (local) {
        const selected = await chooseFile(until);
        if (!selected) { throw invalid('파일 선택을 취소했습니다.'); }
        source = { file: selected, fingerprint: fileIdentity(selected) };
      }
      if (until.aborted || closed) { throw invalid(); }
      const config = { settings: data, source, origin };
      const row = usage();
      if (row.used + 3 > monthlyLimit) { throw invalid('이번 달 PC 통신 한도를 확인해 주세요.'); }
      const encrypted = safeStorage.encryptString(JSON.stringify(config));
      atomicWrite(usageFile, JSON.stringify(row));
      atomicWrite(configFile, encrypted);
      activate(config);
      return status();
    } finally {
      pending = false;
    }
  }

  return {
    async request(data, signal) {
      try {
        if (data?.action === 'enable') { return await enable(data, signal); }
        if (data?.action === 'share') { return await share(data, signal); }
        if (!exact(data, ['action']) || !['pause', 'status'].includes(data.action)) { throw invalid(); }
        if (data.action === 'pause') { halt(true); }
        return status();
      } catch (issue) {
        if (issue?.status === 409) { throw issue; }
        throw invalid('이 PC의 보호 저장소와 선택한 파일을 확인해 주세요.');
      }
    },
    resume() {
      if (closed || active || !fs.existsSync(configFile)) { return; }
      try {
        activate(JSON.parse(safeStorage.decryptString(fs.readFileSync(configFile))));
      } catch {
        console.error('Telegram PC receiver unavailable. Check PC permissions and the monthly limit.');
      }
    },
    close() {
      closed = true;
      halt(false);
    },
  };
}

module.exports = { createWorkChannel };
