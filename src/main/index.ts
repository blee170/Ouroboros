import { BrowserWindow, Menu, Notification, Tray, app, crashReporter, dialog, globalShortcut, nativeImage, session, shell } from 'electron'
import { whisper } from './stt'
import { initDiagnostics, log, logPath } from './diagnostics'
import { startMemoryLog } from './memory-log'
import { secondLaunchBeforeWindow, startupFailureText, stillStartingText } from './startup'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { remoteFileUrl } from '@shared/visuals'
import { RELOAD_LIMIT, RELOAD_WINDOW_MS, ReloadGuard } from '@shared/reattach'
import { Board } from './board'
import { BrowserManager } from './browser-manager'
import { HookServer, PREFERRED_HOOK_PORT } from './hook-server'
import type { PhoneServer } from './phone-server'
import type { Ouro } from './ouro'
import type { VoiceCaller } from './voice-call'
import { globalExternalHooksInstalled, loadExternalToken, setGlobalExternalHooks } from './external'

/** The external-hook token; an unwritable data folder must not stop the app (outside sessions just go unseen). */
function externalTokenOrNull(): string | undefined {
  try {
    return loadExternalToken(app.getPath('userData'))
  } catch (err) {
    log(`external hook token unavailable: ${(err as Error).message}`)
    return undefined
  }
}
import { registerVoiceHotkey, publishReleaseNotes, createSession, initialProjectArg, projectFromArgv, registerIpc, resolveCompatScriptPath, resolveMcpScriptPath, createPhone, createGrokReply, createOuro, createOuroCall, applyOuro, replyServerWanted, warmCallBase, routeExternalHook, routeGate, routeHook, type MainContext, type WindowSession } from './ipc'
import { RoleLibrary } from './roles'
import { BoardTrust } from './board-trust'
import { onBoardWritten } from './workspace-store'
import { PtyManager } from './pty-manager'
import { UserStore } from './workspace-store'
import { Updater, decryptToken } from './updater'
import { SessionRegistry } from './windows'
import { UsageMonitor } from './usage'
import { ENGINE_META, detectEngines, probePath } from './engines'
import { CliWatch, readTextCapped, runCompatCheck } from './cli-watch'
import { findNodeBinary } from './node-runner'
import { issueRef } from '@shared/grokreply'
import { homedir } from 'node:os'

const isDev = !app.isPackaged
let tray: Tray | null = null
let quitting = false
const startedAt = Date.now()
/** Set once the first window exists: until then a failed or stuck start has nothing on screen. */
let started: MainContext | undefined
let askingToQuit = false

/** A launch while this one runs: show it, or, before its first window, offer a way out of a start that hangs. */
function onSecondInstance(argv: string[], cwd: string): void {
  if (started) {
    // `Ouroboros.exe <folder>` while running: open that folder in its own window.
    const root = projectFromArgv(argv, cwd, app.isPackaged)
    if (root) started.openProjectWindow(root)
    else showAll(started)
    return
  }
  const ms = Date.now() - startedAt
  log(`second launch ${Math.round(ms / 1000)} s into a start with no window yet`)
  if (askingToQuit || !app.isReady() || secondLaunchBeforeWindow(ms) === 'wait') return
  askingToQuit = true
  const text = stillStartingText(ms, logPath())
  // not the Sync box: the launch that got us here waits for this handler to return, and a start that is only slow
  // must be able to carry on behind the question
  void dialog
    .showMessageBox({ type: 'warning', title: text.title, message: text.title, detail: text.body, buttons: ['Keep waiting', 'Quit Ouroboros'], defaultId: 0, cancelId: 0, noLink: true })
    .then(({ response }) => {
      askingToQuit = false
      if (response !== 1 || started) return
      log('start abandoned by the owner: no window yet')
      app.exit(1)
    })
    .catch((err: Error) => {
      askingToQuit = false
      log(`still-starting question failed: ${err.message}`)
    })
}

/** A start that threw: before the first window the owner is told and the app ends, so the next launch can work. */
function startupFailed(err: unknown): void {
  log(`startup failed: ${(err as Error)?.stack ?? String(err)}`)
  if (started) return
  const text = startupFailureText(err, logPath())
  dialog.showErrorBox(text.title, text.body)
  app.exit(1)
}

function iconPath(): string {
  const packaged = join(process.resourcesPath ?? '', 'icon.png')
  if (!isDev && existsSync(packaged)) return packaged
  return join(__dirname, '../../resources/icon.png')
}

/** One window = one project. Each window gets its own Board and API scope. */
function createWindow(ctx: MainContext, projectRoot?: string): WindowSession {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f1117',
    title: 'Ouroboros',
    icon: iconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true
    }
  })
  const session = createSession(ctx, win, new Board(), projectRoot)
  ctx.windows.add(session)
  win.on('focus', () => ctx.windows.touch(session.id))
  win.on('close', (e) => {
    // Only the last window hides to the tray; other windows close for real (their cards end).
    if (!quitting && ctx.store.getSettings().minimizeToTray && tray && ctx.windows.size === 1) {
      e.preventDefault()
      win.hide()
    }
  })
  win.on('closed', () => {
    ctx.windows.remove(session.id)
    session.dispose()
  })
  // links in rendered replies and notes are agent-written: only the web may open, and only outside this window
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // A renderer that dies (out of memory, taken down with the GPU process) leaves the window blank for good while every
  // card runs on in main: the page is loaded again and reattaches to the running cards (workspaceLoad, pty.attach).
  // Only this window; a page that keeps dying is left down after RELOAD_LIMIT reloads (the tray's Reload window still works).
  const reloads = new ReloadGuard()
  win.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit' || quitting || win.isDestroyed()) return
    if (!reloads.allow(Date.now())) {
      log(`window ${session.id}: renderer gone (${d.reason}); not reloaded again (${RELOAD_LIMIT} automatic reloads in ${RELOAD_WINDOW_MS / 60_000} min). Tray → Reload window`)
      return
    }
    log(`window ${session.id}: renderer gone (${d.reason}, exit ${d.exitCode}); reloading it, the cards keep running`)
    // a moment's pause: reloading inside the crash notification would race the dying process
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload()
    }, 1000)
  })
  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return session
}

function showAll(ctx: MainContext): void {
  if (ctx.windows.size === 0) {
    createWindow(ctx)
    return
  }
  for (const s of ctx.windows.all()) if (!s.win.isDestroyed()) s.win.show()
  const cur = ctx.windows.current()
  if (cur && !cur.win.isDestroyed()) cur.win.focus()
}

/**
 * The tray's way out of a blank window whose renderer did not die (a GPU crash can leave it so): the shown windows
 * (else the last used one) load their page again, which reattaches to the running cards.
 */
function reloadWindows(ctx: MainContext): void {
  const shown = ctx.windows.all().filter((s) => !s.win.isDestroyed() && s.win.isVisible())
  const cur = ctx.windows.current()
  for (const s of shown.length ? shown : cur && !cur.win.isDestroyed() ? [cur] : []) {
    log(`window ${s.id}: reloaded from the tray, the cards keep running`)
    s.win.show()
    s.win.webContents.reload()
  }
}

function createTray(ctx: MainContext): void {
  const img = nativeImage.createFromPath(iconPath())
  if (img.isEmpty()) return
  tray = new Tray(img.resize({ width: 16, height: 16 }))
  tray.setToolTip('Ouroboros')
  const show = (): void => showAll(ctx)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show Ouroboros', click: show },
      { label: 'New window', click: () => void createWindow(ctx) },
      { label: 'Reload window (cards keep running)', click: () => reloadWindows(ctx) },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('click', show)
}

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', (_e, argv, cwd) => onSecondInstance(argv, cwd))
  // Separate ids: toasts left in Action Center by a dev run must not COM-activate node_modules\electron.exe later.
  app.setAppUserModelId(isDev ? 'dev.blee170.ouroboros.dev' : 'dev.blee170.ouroboros')
  // Electron's default menu keeps Ctrl+R (reloads the page; it reattaches to the running cards) and Ctrl+W live even
  // with the bar hidden; the packaged app has no menu at all (dev keeps it for DevTools)
  if (!isDev) Menu.setApplicationMenu(null)
  // Local-only crash dumps (userData/Crashpad/reports) and a main.log trail: no upload anywhere.
  try {
    crashReporter.start({ submitURL: '', uploadToServer: false, compress: false, ignoreSystemCrashHandler: false })
  } catch {
    /* unsupported platform or already started */
  }
  initDiagnostics(app.getPath('userData'))
  log(`start v${app.getVersion()} electron=${process.versions.electron} ${process.platform} ${process.arch}`)
  process.on('uncaughtException', (err) => log(`uncaughtException: ${err?.stack ?? String(err)}`))
  process.on('unhandledRejection', (err) => log(`unhandledRejection: ${(err as Error)?.stack ?? String(err)}`))
  app.on('child-process-gone', (_e, d) => log(`child-process-gone type=${d.type} reason=${d.reason} exit=${d.exitCode} name=${d.name ?? ''}`))
  app.on('render-process-gone', (_e, wc, d) => log(`render-process-gone wc=${wc.id} reason=${d.reason} exit=${d.exitCode}`))
  // Browser cards present a plain Chrome UA (consistently, client hints included): Google sign-in and
  // bot checks refuse anything that mentions Electron.
  app.userAgentFallback = app.userAgentFallback.replace(/\s?Electron\/[\d.]+/, '').replace(/\s?ouroboros\/[\d.]+/i, '')
  await app.whenReady()

  const ptys = new PtyManager()
  const store = new UserStore(app.getPath('userData'))
  const ctx: MainContext = {
    windows: new SessionRegistry<WindowSession>(),
    openProjectWindow: (projectRoot) => {
      const existing = projectRoot ? ctx.windows.forProject(projectRoot) : undefined
      if (existing) {
        existing.win.show()
        existing.win.focus()
        return existing
      }
      return createWindow(ctx, projectRoot)
    },
    ptys,
    store,
    browsers: new BrowserManager(),
    updater: null as unknown as Updater,
    tmpDir: join(app.getPath('userData'), 'claude-launch'),
    mcpScriptPath: resolveMcpScriptPath(),
    roles: new RoleLibrary(join(app.getPath('userData'), 'roles', 'agency-agents')),
    hookServer: null as unknown as HookServer,
    phone: null as unknown as PhoneServer,
    grokReply: null as unknown as MainContext['grokReply'],
    ouro: null as unknown as Ouro,
    ouroCall: null as unknown as VoiceCaller,
    boardTrust: new BoardTrust(join(app.getPath('userData'), 'board-trust.json'), log),
    usage: new UsageMonitor({ home: homedir(), env: process.env, now: Date.now, fetch: (url, init) => fetch(url, init), detect: detectEngines }),
    cliWatch: new CliWatch({
      file: join(app.getPath('userData'), 'cli-compat.json'),
      detect: async () => (await detectEngines()).map((e) => ({ engine: e.engine, label: ENGINE_META[e.engine].label, installed: e.installed, version: e.version })),
      // the CLIs are looked up on the same PATH the Engines panel detects them with
      check: (engines) => runCompatCheck({ script: resolveCompatScriptPath(), nodeBin: findNodeBinary(), execPath: process.execPath, env: { ...process.env, PATH: probePath(), Path: probePath() } }, engines),
      fetchText: async (url) => {
        // a fixed address that answers directly: a redirect elsewhere is refused, and the body is read up to 4 MB
        const r = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' })
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return readTextCapped(r, 4_000_000)
      },
      log,
      onBroke: (label, version, missing) => {
        if (!Notification.isSupported()) return
        const what = missing
          .slice(0, 3)
          .map((m) => m.text)
          .join(', ')
        new Notification({ title: `${label} ${version} may not work with Ouroboros`, body: `${missing.length} thing${missing.length === 1 ? '' : 's'} Ouroboros relies on ${missing.length === 1 ? 'is' : 'are'} missing (${what}${missing.length > 3 ? ', …' : ''}). Settings → Engines has the list.` }).show()
      }
    })
  }
  onBoardWritten((root, text, fromDisk) => ctx.boardTrust.record(root, text, { fromDisk }))
  ctx.updater = new Updater(() => decryptToken(store.getSettings().githubTokenEnc))
  ctx.hookServer = new HookServer({
    onHook: (nodeId, event) => routeHook(ctx, nodeId, event),
    onExternalHook: (event) => routeExternalHook(ctx, event),
    onStatusLine: (nodeId, body) => ctx.usage.onStatusLine(nodeId, body),
    onGate: (nodeId, input) => routeGate(ctx, nodeId, input),
    // A caller identifies its window by its own card id; unscoped calls go to the current window.
    // a named card must still be on a board: a closed card's token keeps working until relaunch, but reaches no window
    resolveApi: (selfId) => (selfId ? ctx.windows.forNode(selfId)?.api : ctx.windows.current()?.api),
    externalToken: externalTokenOrNull(),
    log
  })
  await ctx.hookServer.start()
  // the installed global hook carries this launch's port and the external token: write it again (an older one has no token)
  // only the instance on the fixed port owns that hook: a second Ouroboros (another data folder, a dev build) leaves it alone
  // an instance on another data folder (a test or dev launch with --user-data-dir) never rewrites it, even on the fixed
  // port: its token is not the owner's, and the owner's app would lose its external sessions until it restarts
  const ownDataFolder = !process.argv.some((a) => a.startsWith('--user-data-dir'))
  if (ownDataFolder && ctx.hookServer.port === PREFERRED_HOOK_PORT && ctx.hookServer.externalToken && globalExternalHooksInstalled()) {
    try {
      setGlobalExternalHooks(true, ctx.hookServer.baseUrl, ctx.hookServer.externalToken)
    } catch (err) {
      log(`external hooks not updated: ${(err as Error).message}`)
    }
  }
  ctx.phone = createPhone(ctx)
  ctx.grokReply = createGrokReply(ctx)
  ctx.ouro = createOuro(ctx)
  ctx.ouroCall = createOuroCall(ctx)
  registerIpc(ctx)
  // the microphone is for the app's own window (the voice composer), audio only: a page in a browser card (its own
  // persist:ouroboros-browser session) gets neither mic nor camera. Everything else keeps Electron's default (allowed).
  const guardMedia = (ses: Electron.Session): void => {
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      if (permission !== 'media') return callback(true)
      const types = (details as { mediaTypes?: string[] }).mediaTypes ?? []
      callback(wc.getType() === 'window' && types.length > 0 && types.every((m) => m === 'audio'))
    })
    ses.setPermissionCheckHandler((wc, permission) => (permission === 'media' ? wc?.getType() === 'window' : true))
  }
  app.on('session-created', guardMedia)
  guardMedia(session.defaultSession)
  guardMedia(session.fromPartition('persist:ouroboros-browser'))
  // Nothing the app's own window draws (a reply's markdown, a diagram in the chat view) may fetch from another
  // machine over file: (a UNC share): Windows would offer the owner's sign-in to it, and the page's CSP does not
  // stop it. Browser cards have their own session and are not touched.
  const ownHost = pathToFileURL(__dirname).host
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const cancel = remoteFileUrl(details.url, ownHost)
    if (cancel) log(`blocked a file request to another machine: ${new URL(details.url).host}`)
    callback({ cancel })
  })
  registerVoiceHotkey(ctx)
  // a CLI that updated itself is checked against what Ouroboros relies on: a while after start, then every 6 hours
  setTimeout(() => void ctx.cliWatch.refresh(), 45_000)
  setInterval(() => void ctx.cliWatch.refresh(), 6 * 3_600_000)
  startMemoryLog(() => app.getAppMetrics())
  const phoneView = store.getSettings().phone
  if (phoneView?.enabled) {
    void ctx.phone.apply(phoneView).then((err) => {
      if (err) log(`[phone] not started: ${err}`)
      // the owner sees that the phone server came up, and with how many phones: a settings file changed behind their back shows here
      if (Notification.isSupported()) new Notification({ title: 'Phone companion is on', body: err ? `Not listening: ${err}` : `${ctx.phone.url} · ${ctx.phone.devices.list.length} phone(s) paired. Turn it off in Settings → Phone.` }).show()
    })
  }

  applyOuro(ctx)
  // Ouro's calls need the Funnel address: asked of Tailscale once when nothing in the settings names it
  if (store.getSettings().ouroCall?.enabled) void warmCallBase(ctx).catch((err) => log(`[ouro-call] funnel address: ${(err as Error).message}`))
  const replyView = store.getSettings().grokReply
  const replyWant = replyServerWanted(store.getSettings())
  if (replyWant.on)
    void ctx.grokReply.server.apply(true, replyWant.port).then((err) => {
      if (!err) return
      log(`[grok-reply] not started: ${err}`)
      // Grok Bot's replies (and Ouro's call webhooks) would be refused at Funnel until this is fixed: said once, not left in a log
      if (Notification.isSupported()) new Notification({ title: 'The reply server is off', body: `It did not start: ${err}. Settings → Grok Bot or Ouro.` }).show()
    })

  const replyIssue = replyView?.githubIssue ? issueRef(replyView.githubIssue) : undefined
  if (replyIssue)
    void ctx.grokReply.mailbox.use(replyIssue).then((err) => {
      if (!err) return
      if (Notification.isSupported()) new Notification({ title: 'Grok Bot replies are off', body: `The GitHub issue cannot be read: ${err}. Settings → Grok Bot.` }).show()
    })

  createWindow(ctx, initialProjectArg())
  started = ctx
  createTray(ctx)
  // a dev build has no section of its own in the CHANGELOG and must not publish the installed version's notes
  if (app.isPackaged) void publishReleaseNotes(ctx, app.getVersion()).catch((err) => log(`[notion] release notes: ${(err as Error).message}`))

  app.on('activate', () => {
    if (ctx.windows.size === 0) createWindow(ctx)
  })
  app.on('before-quit', () => {
    quitting = true
  })
  app.on('will-quit', () => {
    log('will-quit')
    ptys.killAll()
    ctx.hookServer.stop()
    ctx.phone?.stop()
    ctx.grokReply?.server.stop()
    ctx.ouro?.stop()
    whisper.stop()
    globalShortcut.unregisterAll()
  })
  app.on('window-all-closed', () => {
    if (!ctx.store.getSettings().minimizeToTray || !tray) app.quit()
  })
}

void main().catch(startupFailed)
