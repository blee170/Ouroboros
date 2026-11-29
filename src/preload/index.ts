import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC, type OuroborosApi } from '@shared/protocol'
import { createDataRouter } from '@shared/pty-routing'

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const ptyData = createDataRouter()
ipcRenderer.on(IPC.ptyData, (_e, p: { nodeId: string; data: string }) => ptyData.dispatch(p.nodeId, p.data))

const api: OuroborosApi = {
  pty: {
    spawn: (opts) => ipcRenderer.invoke(IPC.ptySpawn, opts),
    write: (nodeId, data) => ipcRenderer.send(IPC.ptyWrite, nodeId, data),
    type: (nodeId, data) => ipcRenderer.send(IPC.ptyType, nodeId, data),
    ownerSaid: (nodeId, text) => ipcRenderer.send(IPC.ptyOwnerSaid, nodeId, text),
    resize: (nodeId, cols, rows) => ipcRenderer.send(IPC.ptyResize, nodeId, cols, rows),
    kill: (nodeId) => ipcRenderer.invoke(IPC.ptyKill, nodeId),
    attach: (nodeId) => ipcRenderer.invoke(IPC.ptyAttach, nodeId),
    pasteImage: (nodeId, path) => ipcRenderer.invoke(IPC.ptyPasteImage, nodeId, path),
    accepts: (nodeId) => ipcRenderer.invoke(IPC.ptyAccepts, nodeId),
    onData: (nodeId, cb) => ptyData.on(nodeId, cb),
    onExit: (cb) => on<{ nodeId: string; code: number }>(IPC.ptyExit, (p) => cb(p.nodeId, p.code))
  },
  claude: {
    launch: (opts) => ipcRenderer.invoke(IPC.claudeLaunch, opts)
  },
  board: {
    sync: (payload) => ipcRenderer.send(IPC.boardSync, payload),
    setSelected: (nodeId) => ipcRenderer.send(IPC.boardSelected, nodeId),
    onAgentStatus: (cb) => on(IPC.agentStatus, cb),
    onActivity: (cb) => on(IPC.boardActivity, cb),
    onHookEvent: (cb) => on(IPC.hookEvent, cb),
    onHandoffFired: (cb) => on(IPC.handoffFired, cb),
    onAddNode: (cb) => on(IPC.boardAddNode, cb),
    onAddEdge: (cb) => on(IPC.boardAddEdge, cb),
    onRemoveNode: (cb) => on(IPC.boardRemoveNode, cb),
    onRemoveEdge: (cb) => on(IPC.boardRemoveEdge, cb),
    onSetNote: (cb) => on(IPC.boardSetNote, cb),
    onUpdateNode: (cb) => on(IPC.boardUpdateNode, cb),
    onExternalSession: (cb) => on(IPC.externalSession, cb),
    onAnnounce: (cb) => on(IPC.announce, cb),
    fireHandoff: (edgeId) => ipcRenderer.invoke(IPC.handoffFire, edgeId),
    listAgents: () => ipcRenderer.invoke(IPC.agentsList),
    sleep: (nodeId) => ipcRenderer.invoke(IPC.cardSleep, nodeId),
    sleepFinished: () => ipcRenderer.invoke(IPC.cardSleepFinished),
    wake: (nodeId, prompt) => ipcRenderer.invoke(IPC.cardWake, nodeId, prompt)
  },
  workspace: {
    load: (projectRoot) => ipcRenderer.invoke(IPC.workspaceLoad, projectRoot),
    trust: (nodeIds, revert) => ipcRenderer.invoke(IPC.workspaceTrust, nodeIds, revert),
    save: (ws) => ipcRenderer.invoke(IPC.workspaceSave, ws),
    openProject: () => ipcRenderer.invoke(IPC.projectOpen),
    recent: () => ipcRenderer.invoke(IPC.projectRecent)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    set: (patch) => ipcRenderer.invoke(IPC.settingsSet, patch)
  },
  worktree: {
    create: (projectRoot, name) => ipcRenderer.invoke(IPC.worktreeCreate, projectRoot, name),
    remove: (projectRoot, path) => ipcRenderer.invoke(IPC.worktreeRemove, projectRoot, path)
  },
  external: {
    installHooks: (enable) => ipcRenderer.invoke(IPC.externalInstallHooks, enable)
  },
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo)
  },
  window: {
    open: (projectRoot) => ipcRenderer.invoke(IPC.windowOpen, projectRoot)
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke(IPC.shellOpenExternal, url),
    openPath: (path, cwd) => ipcRenderer.invoke(IPC.shellOpenPath, path, cwd)
  },
  brief: {
    open: (url, near) => ipcRenderer.invoke(IPC.briefOpen, url, near)
  },
  autonomy: {
    start: (config) => ipcRenderer.invoke(IPC.autonomyStart, config),
    stop: () => ipcRenderer.invoke(IPC.autonomyStop),
    state: () => ipcRenderer.invoke(IPC.autonomyState),
    onChange: (cb) => on(IPC.autonomyChanged, cb)
  },
  activity: {
    get: (nodeId) => ipcRenderer.invoke(IPC.activityGet, nodeId),
    all: () => ipcRenderer.invoke(IPC.activityAll),
    onChange: (cb) => on(IPC.cardActivity, cb)
  },
  changes: {
    summary: (cwd) => ipcRenderer.invoke(IPC.changesSummary, cwd),
    diff: (cwd, file) => ipcRenderer.invoke(IPC.changesDiff, cwd, file),
    revert: (cwd, file) => ipcRenderer.invoke(IPC.changesRevert, cwd, file)
  },
  checkpoints: {
    list: (cwd) => ipcRenderer.invoke(IPC.checkpointsList, cwd),
    create: (cwd, label) => ipcRenderer.invoke(IPC.checkpointsCreate, cwd, label),
    restore: (cwd, id, moveHead) => ipcRenderer.invoke(IPC.checkpointsRestore, cwd, id, moveHead),
    delete: (cwd, id) => ipcRenderer.invoke(IPC.checkpointsDelete, cwd, id)
  },
  session: {
    usage: (sessionId) => ipcRenderer.invoke(IPC.sessionUsage, sessionId)
  },
  chat: {
    read: (nodeId, cursor) => ipcRenderer.invoke(IPC.chatRead, nodeId, cursor)
  },
  usage: {
    get: () => ipcRenderer.invoke(IPC.usageGet),
    refresh: () => ipcRenderer.invoke(IPC.usageRefresh),
    onChange: (cb) => on(IPC.usageChanged, cb)
  },
  engines: {
    detect: () => ipcRenderer.invoke(IPC.enginesDetect),
    compat: (force) => ipcRenderer.invoke(IPC.enginesCompat, force),
    onCompat: (cb) => on(IPC.enginesCompatChanged, cb)
  },
  files: {
    pathFor: (file) => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    },
    saveImage: (bytes, ext) => ipcRenderer.invoke(IPC.filesSaveImage, bytes, ext),
    pasteClipboard: (saveImage) => ipcRenderer.invoke(IPC.filesPasteClipboard, saveImage !== false)
  },
  skills: {
    list: (cwd) => ipcRenderer.invoke(IPC.skillsList, cwd)
  },
  roles: {
    list: (cwd) => ipcRenderer.invoke(IPC.rolesList, cwd),
    fetch: () => ipcRenderer.invoke(IPC.rolesFetch),
    read: (cwd, id) => ipcRenderer.invoke(IPC.rolesRead, cwd, id)
  },
  tasks: {
    list: () => ipcRenderer.invoke(IPC.tasksList),
    create: (input) => ipcRenderer.invoke(IPC.tasksCreate, input),
    update: (id, patch) => ipcRenderer.invoke(IPC.tasksUpdate, id, patch),
    owner: (id, choice, text, shownAt) => ipcRenderer.invoke(IPC.tasksOwner, id, choice, text, shownAt),
    onChange: (cb) => on(IPC.tasksChanged, cb),
    ticketSets: () => ipcRenderer.invoke(IPC.tasksTicketSets),
    importTickets: (feature, cardId) => ipcRenderer.invoke(IPC.tasksImportTickets, feature, cardId)
  },
  mail: {
    list: () => ipcRenderer.invoke(IPC.mailList),
    send: (to, body) => ipcRenderer.invoke(IPC.mailSend, to, body),
    onChange: (cb) => on(IPC.mailChanged, cb)
  },
  voice: {
    transcribe: (wav, override) => ipcRenderer.invoke(IPC.voiceTranscribe, wav, override),
    setListening: (on) => ipcRenderer.invoke(IPC.voiceListening, on),
    onHotkey: (cb) => on(IPC.voiceHotkey, cb)
  },
  ouro: {
    status: () => ipcRenderer.invoke(IPC.ouroStatus),
    configure: (view) => ipcRenderer.invoke(IPC.ouroConfigure, view),
    setToken: (token) => ipcRenderer.invoke(IPC.ouroSetToken, token),
    test: () => ipcRenderer.invoke(IPC.ouroTest)
  },
  ouroCall: {
    status: () => ipcRenderer.invoke(IPC.ouroCallStatus),
    configure: (patch) => ipcRenderer.invoke(IPC.ouroCallConfigure, patch),
    setSecret: (kind, value) => ipcRenderer.invoke(IPC.ouroCallSetSecret, kind, value),
    provision: () => ipcRenderer.invoke(IPC.ouroCallProvision),
    test: () => ipcRenderer.invoke(IPC.ouroCallTest)
  },
  phone: {
    status: () => ipcRenderer.invoke(IPC.phoneStatus),
    interfaces: () => ipcRenderer.invoke(IPC.phoneInterfaces),
    configure: (view) => ipcRenderer.invoke(IPC.phoneConfigure, view),
    pair: () => ipcRenderer.invoke(IPC.phonePair),
    revoke: (id) => ipcRenderer.invoke(IPC.phoneRevoke, id),
    notifyKey: () => ipcRenderer.invoke(IPC.phoneNotifyKey)
  },
  routines: {
    list: () => ipcRenderer.invoke(IPC.routinesList),
    save: (input) => ipcRenderer.invoke(IPC.routinesSave, input),
    remove: (id) => ipcRenderer.invoke(IPC.routinesRemove, id),
    run: (id) => ipcRenderer.invoke(IPC.routinesRun, id),
    onChange: (cb) => on(IPC.routinesChanged, cb)
  },
  decisions: {
    list: () => ipcRenderer.invoke(IPC.decisionsList),
    answer: (id, answer, note) => ipcRenderer.invoke(IPC.decisionsAnswer, id, answer, note),
    onChange: (cb) => on(IPC.decisionsChanged, cb)
  },
  gate: {
    list: () => ipcRenderer.invoke(IPC.gateList),
    resolve: (id, approve) => ipcRenderer.invoke(IPC.gateResolve, id, approve),
    onChange: (cb) => on(IPC.gateChanged, cb)
  },
  grokBot: {
    list: () => ipcRenderer.invoke(IPC.grokBotList),
    resolve: (id, send) => ipcRenderer.invoke(IPC.grokBotResolve, id, send),
    onChange: (cb) => on(IPC.grokBotChanged, cb),
    bots: () => ipcRenderer.invoke(IPC.grokBotBots),
    save: (bots) => ipcRenderer.invoke(IPC.grokBotSave, bots),
    setKey: (botId, key) => ipcRenderer.invoke(IPC.grokBotSetKey, botId, key),
    test: (botId) => ipcRenderer.invoke(IPC.grokBotTest, botId)
  },
  grokReply: {
    status: () => ipcRenderer.invoke(IPC.grokReplyStatus),
    configure: (input) => ipcRenderer.invoke(IPC.grokReplyConfigure, input),
    makeKey: () => ipcRenderer.invoke(IPC.grokReplyMakeKey),
    revoke: () => ipcRenderer.invoke(IPC.grokReplyRevoke)
  },
  github: {
    protection: () => ipcRenderer.invoke(IPC.githubProtection),
    protect: () => ipcRenderer.invoke(IPC.githubProtect),
    setCardToken: (token) => ipcRenderer.invoke(IPC.githubSetCardToken, token),
    cardTokenStatus: (check) => ipcRenderer.invoke(IPC.githubCardTokenStatus, check === true)
  },
  wsl: {
    check: () => ipcRenderer.invoke(IPC.wslCheck)
  },
  phoneControl: {
    check: () => ipcRenderer.invoke(IPC.phoneControlCheck)
  },
  history: {
    list: (rootFilter) => ipcRenderer.invoke(IPC.historyList, rootFilter)
  },
  folders: {
    list: (root) => ipcRenderer.invoke(IPC.foldersList, root)
  },
  browser: {
    register: (nodeId, webContentsId) => ipcRenderer.send(IPC.browserRegister, nodeId, webContentsId),
    unregister: (nodeId) => ipcRenderer.send(IPC.browserUnregister, nodeId)
  },
  bookmarks: {
    list: (query) => ipcRenderer.invoke(IPC.bookmarksList, query)
  },
  tidy: {
    candidates: (olderThanMinutes, includeOwn) => ipcRenderer.invoke(IPC.tidyCandidates, olderThanMinutes, includeOwn === true),
    apply: (ids) => ipcRenderer.invoke(IPC.tidyApply, ids)
  },
  update: {
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    download: () => ipcRenderer.invoke(IPC.updateDownload),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    setToken: (token) => ipcRenderer.invoke(IPC.updateSetToken, token),
    onStatus: (cb) => on(IPC.updateStatus, cb)
  },
  tts: {
    synthesize: (text) => ipcRenderer.invoke(IPC.ttsSynthesize, text),
    cancel: () => ipcRenderer.invoke(IPC.ttsCancel),
    setKey: (engine, key) => ipcRenderer.invoke(IPC.ttsSetKey, engine, key),
    keys: () => ipcRenderer.invoke(IPC.ttsKeys)
  },
  notion: {
    setToken: (token) => ipcRenderer.invoke(IPC.notionSetToken, token),
    status: () => ipcRenderer.invoke(IPC.notionStatus),
    test: (which) => ipcRenderer.invoke(IPC.notionTest, which),
    addViews: () => ipcRenderer.invoke(IPC.notionViews)
  },
  obsidian: {
    pick: () => ipcRenderer.invoke(IPC.obsidianPick),
    exportNow: () => ipcRenderer.invoke(IPC.obsidianExport)
  }
}

contextBridge.exposeInMainWorld('ouroboros', api)
