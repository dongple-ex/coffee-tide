const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { createBridge } = require('./bridge.cjs');
const { createCliAi } = require('./cli-ai.cjs');
const { createWorkDevice } = require('./work-device.cjs');
const { createWorkChannel } = require('./work-channel.cjs');
const { safeStorage, showWorkDialog, chooseFile, openTray } = require('./tauri-work.cjs');

const [origin, directory, legacyDirectory] = process.argv.slice(2);
const preferencesFile = path.join(directory, 'preferences.json');
const providers = ['claude_cli', 'codex_cli'];
const defaults = {
  name: 'AI 바리스타', speech: '', title: '', accent: '#bd7957', avatar: 'persona_barista_v2.webp',
  presetId: '', connected: false, code: '', desktopChat: false, webMiniCardControl: false,
  aiProvider: 'default', terminalAi: null, terminalModel: '',
};
let prefs = { appearance: 'cup' };
for (const file of [preferencesFile, path.join(legacyDirectory, 'preferences.json')]) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const position = saved.position;
    prefs = {
      appearance: saved.appearance === 'photo' ? 'photo' : 'cup',
      ...(Number.isSafeInteger(position?.x) && Number.isSafeInteger(position?.y) ? { position } : {}),
      cliAi: saved.cliAi,
    };
    break;
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('Could not read Barista preferences:', error.code || error.name);
    }
  }
}

let state = { ...defaults, chatSession: 0, appearance: prefs.appearance };
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const publish = next => {
  state = { ...state, ...next };
  send({ event: 'state', value: state });
};
const save = next => {
  const updated = { ...prefs, ...next };
  fs.mkdirSync(directory, { recursive: true });
  const temporary = preferencesFile + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(updated));
  fs.renameSync(temporary, preferencesFile);
  prefs = updated;
};

const workDevice = createWorkDevice({ origin, directory, safeStorage, showDialog: showWorkDialog });
const workChannel = createWorkChannel({ origin, directory, workDevice, safeStorage, showDialog: showWorkDialog, chooseFile, openTray });
const cli = createCliAi({
  defaultDirectory: path.join(directory, 'ai-workspace'),
  settings: prefs.cliAi,
  showWorkDialog,
  workDevice,
  save: cliAi => save({ cliAi }),
  onStatus: status => {
    if (state.aiProvider === status.provider) {
      publish({ terminalAi: status, terminalModel: cli.config(status.provider).model });
    }
  },
});
const windows = new Map();
let windowId = 0;
const bridge = createBridge({
  origin,
  port: process.argv.includes('--smoke-test') ? 0 : 47381,
  cliAi: cli,
  workChannel,
  windowControl: true,
  onPair() {
    publish({ connected: true, code: '', desktopChat: false, chatSession: state.chatSession + 1 });
    send({ event: 'show' });
  },
  onState(snapshot) {
    const provider = snapshot.aiProvider;
    const native = providers.includes(provider);
    publish({ ...snapshot, terminalAi: native ? cli.status(provider) : null, terminalModel: native ? cli.config(provider).model : '', connected: true, code: '' });
  },
  onDisconnect(code) {
    send({ event: 'restore' });
    publish({ ...defaults, chatSession: state.chatSession + 1, code });
  },
  onWindow(action, marker) {
    const id = ++windowId;
    return new Promise(resolve => {
      const timer = setTimeout(() => settle(false), 8000);
      const settle = ok => {
        clearTimeout(timer);
        windows.delete(id);
        resolve(ok);
      };
      windows.set(id, settle);
      send({ event: 'window', id, value: { action, marker } });
    });
  },
});

function modelContextMatches(value) {
  return state.connected && value?.session === state.chatSession && value?.provider === state.aiProvider && providers.includes(value.provider);
}

async function request(name, value) {
  switch (name) {
    case 'action': return bridge.queueAction(value.name, value.marker);
    case 'appearance':
      if (!['cup', 'photo'].includes(value)) {
        throw new Error('지원하지 않는 캐릭터 모습입니다.');
      }
      save({ appearance: value });
      publish({ appearance: value });
      return null;
    case 'position': save({ position: value }); return null;
    case 'reset': bridge.reset(); return null;
    case 'requestOpen': return bridge.requestOpen();
    case 'chatSend': return bridge.requestChat(value);
    case 'aiStatus': {
      const provider = state.aiProvider;
      if (!providers.includes(provider)) {
        return null;
      }
      try {
        return await cli.status(provider, true);
      } catch (error) {
        return { ...cli.status(provider), refreshError: error.message };
      }
    }
    case 'aiModels': {
      if (!modelContextMatches(value)) {
        throw new Error('웹 연결과 선택한 AI를 다시 확인해 주세요.');
      }
      const catalog = await cli.models(value.provider);
      if (!modelContextMatches(value)) {
        throw new Error('연결이 변경되었습니다. 다시 조회해 주세요.');
      }
      return { catalog, model: cli.config(value.provider).model };
    }
    case 'aiModelSave':
      if (!modelContextMatches(value) || typeof value.model !== 'string') {
        throw new Error('웹 연결과 선택한 AI를 다시 확인해 주세요.');
      }
      return { model: cli.configure(value.provider, { ...cli.config(value.provider), model: value.model }).model };
    case 'aiUsage': return providers.includes(state.aiProvider) ? cli.status(state.aiProvider).usage.url : null;
    default: throw new Error('지원하지 않는 바리스타 요청입니다.');
  }
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', async line => {
  let message;
  try {
    message = JSON.parse(line);
    if (message.name === 'windowResult') {
      windows.get(message.id)?.(message.value === true);
      return;
    }
    const value = await request(message.name, message.value);
    if (message.id !== undefined) {
      send({ id: message.id, value });
    }
  } catch (error) {
    if (message?.id !== undefined) {
      send({ id: message.id, error: error.message });
    } else {
      console.error('Could not process desktop notification:', error.code || error.name);
    }
  }
});
input.once('close', async () => {
  for (const settle of windows.values()) {
    settle(false);
  }
  await bridge.close();
});
bridge.listen().then(port => {
  state.code = bridge.code;
  workChannel.resume();
  send({ event: 'ready', value: { port, position: prefs.position, state } });
}).catch(error => {
  send({ event: 'failed', value: error.code === 'EADDRINUSE'
    ? '연결 포트를 사용할 수 없습니다. 다른 데스크톱 바리스타를 종료한 뒤 다시 실행해 주세요.'
    : '웹 연결을 시작하지 못했습니다. 바리스타를 다시 실행해 주세요.' });
  input.close();
});
