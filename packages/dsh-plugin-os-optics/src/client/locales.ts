/** Runtime UI strings for the OS Optics workbench (en and zh are the runtime's required baselines). */
import type { PoolRefusal, ViewerState } from './viewer-pool.ts'
import { headerEn, headerZh } from './workbench-locales.ts'
import { designStopEn, designStopZh } from './design-stop-locales.ts'
import { memoryNoticeEn, memoryNoticeZh } from './memory-notice-locales.ts'
import { projectViewerEn, projectViewerZh } from './project-viewer-locales.ts'
import { designBindingEn, designBindingZh } from './design-binding-locales.ts'

export const NS = 'osOptics.workbench'

export const en = {
  ...headerEn,
  ...designStopEn,
  ...projectViewerEn,
  ...designBindingEn,
  ...memoryNoticeEn,
  'product.name': 'OS Optics',
  'product.workbench': 'Optical design workbench',
  'chat.title': 'OS Optics assistant',
  'mode.group': 'Chat presentation',
  'mode.docked': 'Docked',
  'mode.floating': 'Floating',
  'mode.minimized': 'Minimized',
  'mode.restore': 'Restore',
  'mode.resize': 'Resize chat column',
  'mode.resizeCard': 'Resize chat card',
  'mode.move': 'Move chat card',
  'status.ready': 'Ready',
  'status.running': 'Running',
  'status.waiting': 'Waiting for the model',
  'status.needs-input': 'Input requested',
  'status.finished': 'Finished',
  'status.failed': 'Failed',
  'status.no-session': 'No session',
  'viewer.title': 'OS Optics Viewer',
  'viewer.no-session': 'Open a session in a workspace to show its Viewer.',
  'viewer.no-endpoint': 'The 3D Viewer is not open for this workspace yet. It appears here as soon as it starts, for example when the assistant runs or shows a design.',
  'viewer.no-endpoint-project': 'This project has no 3D Viewer yet. It appears here when the assistant runs or shows a design in this project. The example and your OS Optics requirements are in the OS Optics workspace.',
  'viewer.restarting': 'The 3D Viewer stopped and is restarting. Your design comes back here in a moment.',
  'viewer.saveNotMade': 'A file from the 3D Viewer was not saved. Save it again in a moment.',
  'viewer.backHome': 'Back to OS Optics workspace',
  'viewer.retryWaiting': 'Tries so far: {n}. OS Optics keeps trying by itself.',
  'viewer.retryingNow': 'Trying again now (try {n})…',
  'viewer.retryHint': 'If this does not change within a minute, quit OS Optics and start it again; that starts this Viewer afresh.',
  'viewer.details': 'Details for support',
  'viewer.refused': 'The Viewer endpoint was refused',
  'viewer.connecting': 'Connecting to the Viewer…',
  'viewer.connected': 'Viewer connected',
  'viewer.disconnected': 'The 3D Viewer is not answering. It appears here again as soon as it runs, for example when the assistant runs or shows a design.',
  'viewer.selection': 'Selected node',
  'viewer.refusalCode': 'Code',
  'refusal.too-large': 'The Viewer endpoint file is too large to be a valid descriptor.',
  'refusal.not-json': 'The Viewer endpoint file is not valid JSON.',
  'refusal.not-object': 'The Viewer endpoint file does not describe a Viewer.',
  'refusal.missing-url': 'The Viewer endpoint file has no URL.',
  'refusal.not-embeddable': 'This Viewer was not started for embedding. Start it with os-optics-kit view --embed.',
  'refusal.not-http': 'The Viewer address must use plain http on this computer.',
  'refusal.not-loopback': 'The Viewer address is not on this computer, so it is not embedded.',
  'refusal.unsupported-host': 'The Viewer must use the address 127.0.0.1; localhost and [::1] are not embedded.',
  'refusal.no-explicit-port': 'The Viewer address has no port number.',
  'refusal.bad-port': 'The Viewer address uses a port that cannot be embedded safely.',
  'refusal.credentials-in-url': 'The Viewer address contains a user name or password, so it is not embedded.',
  'refusal.bad-url': 'The Viewer address is not a valid URL.',
  'refusal.unsupported-schema': 'This Viewer endpoint format is not supported. Update the OS Optics kit or this plugin.',
  'refusal.not-canonical': 'The Viewer endpoint file is inconsistent, so it is not trusted.',
  'refusal.missing-instance': 'The Viewer endpoint file does not identify the Viewer instance.',
  'refusal.no-secret': 'The Viewer endpoint file has no key, so the Viewer cannot be verified.',
  'refusal.bad-secret': 'The Viewer endpoint file has an invalid key, so the Viewer cannot be verified.',
  'refusal.stale-descriptor': 'This endpoint file is older than the Viewer already running at its address. Restart the Viewer for this workspace.',
  'refusal.wrong-instance': 'A different Viewer is answering at this address. Restart the Viewer for this workspace.',
  'refusal.redirect': 'The Viewer address redirected elsewhere, so it was not followed.',
  'refusal.navigation-blocked': 'The Viewer tried to open a page outside its own address and was stopped.',
  'refusal.boundary-unavailable': 'The Viewer could not be isolated safely in this window, so it was not loaded.',
  'refusal.host-origin': 'The Viewer address is the same as this app, so it cannot be embedded safely.',
  'refusal.auth-timeout': 'The 3D Viewer did not open in this window in time. It may still be starting, or it did not accept this window.',
  'refusal.auth-failed': 'The Viewer could not prove it is the one this workspace started.',
  'layout.follow': 'Follow agent',
  'layout.followHint': 'You chose the chat presentation, so layout requests from the agent are paused. Click to follow them again.',
  'layout.reason': 'Why the agent changed the layout',
  'layout.reset': 'Reset layout',
  'layout.resetHint': 'Return the chat to its default docked column and size',
  'design.label': 'Design mode',
  'design.autonomous': 'Autonomous',
  'design.user-directed': 'User-Directed',
  'design.autonomousHint': 'The agent leads the design and decides per task whether to work alone or as a team with helpers and independent reviews. New sessions start as the OS Optics lead.',
  'design.user-directedHint': 'The agent follows your direction and starts no team on its own. Every tool, skill and preset stays available.',
  'design.saving': 'Saving the design mode…',
  'design.notSaved': 'The design mode was not saved. Try again.',
  'about.open': 'About',
  'about.title': 'About the OS Optics workbench',
  'about.pluginVersion': 'Plugin version',
  'about.viewerStatus': 'Viewer',
  'about.viewerInstance': 'Viewer instance',
  'about.kitVersion': 'Kit version',
  'about.unknown': 'Not known',
  'about.copy': 'Copy diagnostics',
  'about.copyHint': 'Copies a plain-text summary for a support request. Keys, nonces and proofs are left out and your home folder is shown as ~.',
  'about.copied': 'Diagnostics copied.',
  'about.copyFailed': 'Could not copy. Select the text below and copy it.',
  'about.close': 'Close',
  'viewer.state.no-session': 'No session',
  'viewer.state.no-endpoint': 'Viewer not running',
  'viewer.state.refused': 'Viewer refused',
  'viewer.state.connecting': 'Connecting',
  'viewer.state.connected': 'Connected',
  'viewer.state.disconnected': 'Disconnected',
  'start.open': 'Start',
  'start.openHint': 'Model setup, connection test and ways to begin',
  'start.title': 'Welcome to OS Optics',
  'start.subtitle': 'Design, import and analyze optical systems together with an AI assistant. Connect a model once, then start working.',
  'start.close': 'Close',
  'model.heading': '1. Connect a model',
  'model.loading': 'Checking the model setup…',
  'model.none': 'No model is ready yet. OS Optics needs one AI model to work. Choose how you reach one below.',
  'model.default': 'Default model',
  'model.ready': 'Model ready',
  'model.error': 'The model setup could not be read. Reload the page, or check Settings → Models.',
  'model.change': 'Change or add a model',
  'model.unusable': 'The default model cannot be used right now, so a design session would fail when you send a request.',
  'model.working': 'Working now',
  'model.unusableHint': 'To fix it, open a session (for example with New requirement below) and choose a working model in the model menu of the chat box. That choice becomes the default for new sessions. Or finish the default model\'s setup under Models below.',
  'setup.makeDefault': 'New sessions use the default model. After you add a model, choose it once in the model menu of the chat box; that choice becomes the default.',
  'test.button': 'Test connection',
  'test.running': 'Testing the connection… This can take up to two minutes while a local model loads.',
  'test.ok': 'Connected. The model answered and can call OS Optics tools.',
  'test.unavailable': 'The test could not run. Reload the page and try again.',
  'test.details': 'Technical details',
  'test.step.route': 'Model route',
  'test.step.listing': 'Model list',
  'test.step.completion': 'Test reply with a tool call',
  'test.status.pass': 'OK',
  'test.status.fail': 'Failed',
  'test.status.catalog': 'Known model',
  'test.status.skipped': 'Not offered by this server',
  'test.status.unlisted': 'Does not name this model',
  'test.fail.no-route': 'No model is set up.',
  'test.hint.no-route': 'Choose one of the ways below to reach a model and save it.',
  'test.fail.not-configured': 'This provider is not set up.',
  'test.hint.not-configured': 'Open its card under Models and complete it.',
  'test.fail.missing-key': 'The API key is missing.',
  'test.hint.missing-key': 'Paste the key into the provider card under Models and press Apply. A local server without keys still needs a placeholder such as "unused".',
  'test.fail.auth': 'The API key was rejected.',
  'test.hint.auth': 'Check that the key is complete and still valid, then paste it again and save. If the key is right, the account may not include this model, or the provider may not serve your region.',
  'test.fail.unknown-model': 'The server does not know this model name.',
  'test.hint.unknown-model': 'Check the model ID, or press Fetch available models in the provider card and pick one.',
  'test.fail.wrong-address': 'Something answered at this address, but not a model service.',
  'test.hint.wrong-address': 'Check the Base URL in the provider card. Most servers need /v1 at its end (for example http://127.0.0.1:11434/v1), and nothing after it.',
  'test.fail.unreachable': 'The server could not be reached.',
  'test.hint.unreachable': 'Check the Base URL address and port and that the server is running. For a server on another computer, check that this computer can reach it.',
  'test.fail.timeout': 'The server did not answer in time.',
  'test.hint.timeout': 'The server may be busy, or a large model may still be loading. Wait a moment and test again.',
  'test.fail.tls': 'A secure (TLS) connection could not be made.',
  'test.hint.tls': 'Check the https address. If your company gateway uses its own certificate, that certificate must be trusted on this computer (NODE_EXTRA_CA_CERTS).',
  'test.fail.proxy': 'The connection through the proxy failed.',
  'test.hint.proxy': 'Check the proxy setting (HTTPS_PROXY). Add local and LAN addresses to NO_PROXY.',
  'test.fail.no-tool-calls': 'The model did not use the tools it was offered.',
  'test.hint.no-tool-calls': 'OS Optics works through tool calls. Choose a model that supports tool calling, or enable it on the server (vLLM and SGLang need a tool-call parser).',
  'test.fail.context': 'The model’s context length is too small.',
  'test.hint.context': 'The first message of a conversation alone takes about {min} tokens. Run the model with at least {n}: Ollama with OLLAMA_CONTEXT_LENGTH={n}, LM Studio with lms load <model> --context-length {n}, vLLM with --max-model-len {n}, SGLang with --context-length {n}.',
  'test.context': 'Context length: {n} tokens',
  'test.context.has': 'It is {n} tokens now.',
  'test.context.less': 'The server runs this model with {n} tokens, but the provider card says {m}. A longer conversation will fail or lose its beginning. Raise the context length on the server, or enter {n} in the card.',
  'test.fail.cut-off': 'The server’s answer broke off before its end.',
  'test.hint.cut-off': 'If every message ends like this, the Base URL may lead to a web page or another service, not to a model. If it happened once, the server may have restarted or run out of memory; check its log.',
  'test.fail.unusable': 'The model’s answer could not be used: it was empty, or its tool call was not valid.',
  'test.hint.unusable': 'Small models do this now and then. If it happens often, choose a larger model, or check on the server that the tool-call and reasoning settings fit this model.',
  'test.fail.repeats': 'The model repeated the same steps without getting anywhere, so its work was stopped.',
  'test.hint.repeats': 'Tell it what to do differently, or give it a smaller task. If it happens often, choose a larger model.',
  'test.fail.rate-limit': 'The provider is limiting requests, or the quota is used up.',
  'test.hint.rate-limit': 'Wait a minute and test again, or check the plan and balance of the account.',
  'test.fail.server': 'The server reported an error.',
  'test.hint.server': 'Wait a minute and test again; a local server may still be loading the model. If it keeps happening, check the server log.',
  'test.fail.other': 'The test failed.',
  'test.hint.other': 'See the technical details below, or copy diagnostics from About for a support request.',
  'choice.heading': 'How do you reach a model?',
  'choice.cloud': 'Cloud provider',
  'choice.cloudHint': 'You have an account and an API key, for example DeepSeek.',
  'choice.gateway': 'Company gateway',
  'choice.gatewayHint': 'Your IT team runs an OpenAI-compatible endpoint.',
  'choice.local': 'This computer or LAN',
  'choice.localHint': 'Ollama, vLLM or SGLang on your own hardware.',
  'cloud.providers': 'Providers this runtime can set up',
  'local.server': 'Server',
  'local.step1': 'Start the server first and load the model.',
  'local.lan': 'Server on another computer in your network? Put that computer’s address in place of the address in Base URL.',
  'local.field.route': 'Provider ID',
  'local.field.endpoint': 'Base URL',
  'local.field.api': 'API protocol',
  'local.field.key': 'API key',
  'local.field.model': 'Model ID',
  'local.keyValue': 'The server’s --api-key value, or any placeholder such as "unused" when it checks none',
  'local.context': 'Give the model a context length of at least {n} tokens, and enter the same number in the provider card. The first message alone takes about {min}; with less room a server refuses it, and Ollama cuts it without saying so. Ollama starts with 4096 on a computer with less than 24 GB of graphics memory. Where to set it:',
  'local.context.ollama': 'Ollama: OLLAMA_CONTEXT_LENGTH={n} in the environment of the server, or the context length slider in the settings of its app.',
  'local.context.lmstudio': 'LM Studio: Context Length when you load the model, or lms load <model> --context-length {n}.',
  'local.context.vllm': 'vLLM: --max-model-len {n}. SGLang: --context-length {n}.',
  'chatError.kept': 'What was done so far is kept. Once the model answers again, send "continue" to go on.',
  'chatError.keptLong': 'What was done so far is kept. If this conversation is already long, go on in a new one.',
  'chatError.model': 'Model setup',
  'modelRetry.waiting': 'OS Optics is waiting for the model and tries again by itself. What was done so far is kept.',
  'modelRetry.next': 'Next try in {time}.',
  'modelRetry.now': 'Next try in a moment.',
  'modelRetry.other': 'To go on with another model, stop, choose it and send "continue".',
  'modelRetry.sent': 'A model request failed and was sent again ({n} times).',
  'modelRetry.sentOnce': 'A model request failed and was sent again.',
  'modelRetry.stopped': 'A model request failed. The wait for the next try has ended.',
  'waiting.one': 'Your message waits until the current work ends. This can take a long time.',
  'waiting.other': '{n} of your messages wait until the current work ends. This can take a long time.',
  'waiting.heldOne': 'Your message has not been read yet. The assistant reads it when it goes on: send any message to continue. Closing OS Optics can delete it.',
  'waiting.heldOther': '{n} of your messages have not been read yet. The assistant reads them when it goes on: send any message to continue. Closing OS Optics can delete them.',
  'waiting.send': 'Send now',
  'waiting.sendHint': 'The assistant reads it at its next step. Commands and helpers that are running go on.',
  'waiting.failed': 'It could not be sent. Try again.',
  'copy': 'Copy',
  'copied': 'Copied',
  'models.unavailable': 'The Models settings page is not available here. Open Settings → Models.',
  'begin.heading': '2. Start working',
  'begin.workspace': 'Workspace',
  'begin.new': 'New requirement',
  'begin.newHint': 'Describe what you need; the assistant designs it.',
  'begin.open': 'Open an existing design',
  'begin.openHint': 'A Zemax .zmx, CODE V .seq or .len prescription, or an OS Optics project.',
  'begin.openPrescription': 'Prescription file (.zmx, .seq, .len)',
  'begin.openProject': 'OS Optics project folder…',
  'begin.analyze': 'Analyze a design',
  'begin.analyzeHint': 'Spot size, aberrations and MTF of the current design.',
  'begin.example': 'See an example',
  'begin.exampleHint': 'A finished example design in the Viewer. No model needed.',
  'begin.viewer': 'Show the Viewer',
  'begin.viewerHint': 'Opens this workspace\'s 3D Viewer. It shows the workspace\'s starter design if it has one; it is not a separate example. No model needed.',
  'begin.draftNote': 'Each choice puts a draft into the chat box. Nothing is sent until you press Send.',
  'begin.needsModel': 'You can prepare a draft now; sending it needs a working model.',
  'begin.exampleUnavailable': 'The Viewer is not running for this workspace yet, so nothing can be shown.',
  'begin.pickerUnavailable': 'Folder picking is not available here; type the folder path into the draft instead.',
  'begin.unavailable': 'The chat is not available yet. Reload the page and try again.',
  'draft.pathPlaceholder': '<folder path>',
  'draft.new': 'New optical design.\nGoal: \nKey requirements (wavelengths, focal length or magnification, field of view, aperture or F-number, size limits): \nConstraints (preferred parts or materials, budget): \nWhat I want at the end (layout, performance report, parts list): ',
  'draft.prescription': 'Import the lens prescription I attach to this message (.zmx, .seq or .len) as an OS Optics project, show it in the Viewer and summarize what it contains. Do not change the design yet.\nFile: ',
  'draft.project': 'Open the OS Optics project in {path}, show it in the Viewer and summarize its current state. Do not change the design yet.',
  'draft.analyze': 'Analyze the current design: spot size, aberrations, MTF and anything else that matters for it. Show the results in the Viewer and do not change the design.\nWhat matters most to me: ',
}

export type WorkbenchDict = typeof en

export const zh: WorkbenchDict = {
  ...headerZh,
  ...designStopZh,
  ...projectViewerZh,
  ...designBindingZh,
  ...memoryNoticeZh,
  'product.name': 'OS Optics',
  'product.workbench': '光学设计工作台',
  'chat.title': 'OS Optics 助手',
  'mode.group': '对话呈现方式',
  'mode.docked': '停靠',
  'mode.floating': '浮动',
  'mode.minimized': '最小化',
  'mode.restore': '还原',
  'mode.resize': '调整对话栏宽度',
  'mode.resizeCard': '调整对话卡片大小',
  'mode.move': '移动对话卡片',
  'status.ready': '就绪',
  'status.running': '运行中',
  'status.waiting': '等待模型恢复',
  'status.needs-input': '等待输入',
  'status.finished': '已完成',
  'status.failed': '失败',
  'status.no-session': '无会话',
  'viewer.title': 'OS Optics 查看器',
  'viewer.no-session': '在工作区中打开会话后显示其查看器。',
  'viewer.no-endpoint': '此工作区的 3D 查看器尚未打开。查看器一启动就会显示在这里，例如助手运行或展示设计时。',
  'viewer.no-endpoint-project': '此项目还没有 3D 查看器。当助手在此项目中运行或展示设计时，查看器会显示在这里。示例和你的 OS Optics 需求位于 OS Optics 工作区。',
  'viewer.restarting': '3D 查看器已停止，正在重新启动。你的设计稍后会回到这里。',
  'viewer.saveNotMade': '来自 3D 查看器的一个文件没有保存。请稍后再保存一次。',
  'viewer.backHome': '返回 OS Optics 工作区',
  'viewer.retryWaiting': '已尝试 {n} 次。OS Optics 会继续自动重试。',
  'viewer.retryingNow': '正在再次尝试（第 {n} 次）…',
  'viewer.retryHint': '如果一分钟内仍无变化，请退出 OS Optics 并重新启动，这会重新启动此查看器。',
  'viewer.details': '供技术支持参考的详情',
  'viewer.refused': '查看器端点被拒绝',
  'viewer.connecting': '正在连接查看器…',
  'viewer.connected': '查看器已连接',
  'viewer.disconnected': '3D 查看器没有响应。它一运行就会重新显示在这里，例如助手运行或展示设计时。',
  'viewer.selection': '已选节点',
  'viewer.refusalCode': '代码',
  'refusal.too-large': '查看器端点文件过大，不是有效的描述文件。',
  'refusal.not-json': '查看器端点文件不是有效的 JSON。',
  'refusal.not-object': '查看器端点文件没有描述查看器。',
  'refusal.missing-url': '查看器端点文件中没有地址。',
  'refusal.not-embeddable': '此查看器不是以嵌入方式启动的。请使用 os-optics-kit view --embed 启动。',
  'refusal.not-http': '查看器地址必须是本机的 http 地址。',
  'refusal.not-loopback': '查看器地址不在本机，因此未嵌入。',
  'refusal.unsupported-host': '查看器必须使用 127.0.0.1 地址；localhost 和 [::1] 不会被嵌入。',
  'refusal.no-explicit-port': '查看器地址缺少端口号。',
  'refusal.bad-port': '查看器地址使用的端口无法安全嵌入。',
  'refusal.credentials-in-url': '查看器地址包含用户名或密码，因此未嵌入。',
  'refusal.bad-url': '查看器地址不是有效的 URL。',
  'refusal.unsupported-schema': '不支持此查看器端点格式。请更新 OS Optics 工具包或本插件。',
  'refusal.not-canonical': '查看器端点文件内容不一致，因此不被信任。',
  'refusal.missing-instance': '查看器端点文件未标明查看器实例。',
  'refusal.no-secret': '查看器端点文件缺少密钥，无法验证查看器。',
  'refusal.bad-secret': '查看器端点文件中的密钥无效，无法验证查看器。',
  'refusal.stale-descriptor': '此端点文件比该地址上正在运行的查看器更旧。请为此工作区重新启动查看器。',
  'refusal.wrong-instance': '该地址上响应的是另一个查看器。请为此工作区重新启动查看器。',
  'refusal.redirect': '查看器地址重定向到了其他位置，未跟随。',
  'refusal.navigation-blocked': '查看器试图打开其地址以外的页面，已被阻止。',
  'refusal.boundary-unavailable': '无法在此窗口中安全隔离查看器，因此未加载。',
  'refusal.host-origin': '查看器地址与本应用相同，无法安全嵌入。',
  'refusal.auth-timeout': '3D 查看器未能及时在此窗口中打开。它可能仍在启动，或未接受此窗口。',
  'refusal.auth-failed': '查看器无法证明它就是此工作区启动的查看器。',
  'layout.follow': '跟随助手',
  'layout.followHint': '你已手动选择对话呈现方式，助手的布局请求已暂停。点击后重新跟随。',
  'layout.reason': '助手调整布局的原因',
  'layout.reset': '重置布局',
  'layout.resetHint': '将对话恢复为默认的停靠栏和大小',
  'design.label': '设计模式',
  'design.autonomous': '自主设计',
  'design.user-directed': '用户主导',
  'design.autonomousHint': '智能体主导设计，按任务决定独自完成，还是带着子智能体和独立评审以团队方式进行。新会话以 OS Optics lead 开始。',
  'design.user-directedHint': '智能体按你的指示工作，不会主动组建团队。所有工具、skill 和预设仍可使用。',
  'design.saving': '正在保存设计模式…',
  'design.notSaved': '设计模式未能保存，请重试。',
  'about.open': '关于',
  'about.title': '关于 OS Optics 工作台',
  'about.pluginVersion': '插件版本',
  'about.viewerStatus': '查看器',
  'about.viewerInstance': '查看器实例',
  'about.kitVersion': '工具包版本',
  'about.unknown': '未知',
  'about.copy': '复制诊断信息',
  'about.copyHint': '复制一份用于技术支持的纯文本摘要。其中不含密钥、随机数和证明，主目录显示为 ~。',
  'about.copied': '诊断信息已复制。',
  'about.copyFailed': '无法复制。请选中下面的文本并手动复制。',
  'about.close': '关闭',
  'viewer.state.no-session': '无会话',
  'viewer.state.no-endpoint': '查看器未运行',
  'viewer.state.refused': '查看器被拒绝',
  'viewer.state.connecting': '连接中',
  'viewer.state.connected': '已连接',
  'viewer.state.disconnected': '已断开',
  'start.open': '开始',
  'start.openHint': '模型设置、连接测试和开始方式',
  'start.title': '欢迎使用 OS Optics',
  'start.subtitle': '与 AI 助手一起设计、导入和分析光学系统。先连接一次模型，然后开始工作。',
  'start.close': '关闭',
  'model.heading': '1. 连接模型',
  'model.loading': '正在检查模型设置…',
  'model.none': '还没有可用的模型。OS Optics 需要一个 AI 模型才能工作。请在下面选择获取模型的方式。',
  'model.default': '默认模型',
  'model.ready': '模型已就绪',
  'model.error': '无法读取模型设置。请刷新页面，或检查“设置 → 模型”。',
  'model.change': '更改或添加模型',
  'model.unusable': '默认模型现在无法使用，发送请求时设计会话会失败。',
  'model.working': '可用的模型',
  'model.unusableHint': '解决方法：打开一个会话（例如用下面的“新建需求”），在聊天框的模型菜单中选择一个可用的模型，这个选择会成为新会话的默认模型。也可以在下面的“模型”中完成默认模型的设置。',
  'setup.makeDefault': '新会话使用默认模型。添加模型后，在聊天框的模型菜单中选择它一次，这个选择就会成为默认模型。',
  'test.button': '测试连接',
  'test.running': '正在测试连接…本地模型加载时可能需要两分钟左右。',
  'test.ok': '已连接。模型已响应，并且可以调用 OS Optics 工具。',
  'test.unavailable': '无法进行测试。请刷新页面后重试。',
  'test.details': '技术细节',
  'test.step.route': '模型路由',
  'test.step.listing': '模型列表',
  'test.step.completion': '带工具调用的测试回复',
  'test.status.pass': '通过',
  'test.status.fail': '失败',
  'test.status.catalog': '已知模型',
  'test.status.skipped': '此服务器不提供',
  'test.status.unlisted': '未列出此模型',
  'test.fail.no-route': '尚未设置模型。',
  'test.hint.no-route': '请在下面选择一种获取模型的方式并保存。',
  'test.fail.not-configured': '此提供商尚未设置。',
  'test.hint.not-configured': '请在“模型”中打开它的卡片并填写完整。',
  'test.fail.missing-key': '缺少 API 密钥。',
  'test.hint.missing-key': '请把密钥粘贴到“模型”中对应提供商的卡片里，然后点击“保存”。不校验密钥的本地服务器也需要一个占位值，例如 "unused"。',
  'test.fail.auth': 'API 密钥被拒绝。',
  'test.hint.auth': '请确认密钥完整且仍然有效，然后重新粘贴并保存。如果密钥无误，可能是账户未开通该模型，或提供商不向你所在的地区提供服务。',
  'test.fail.unknown-model': '服务器不认识这个模型名称。',
  'test.hint.unknown-model': '请检查模型 ID，或在提供商卡片中点击“获取可用模型”并选择一个。',
  'test.fail.wrong-address': '此地址有响应，但不是模型服务。',
  'test.hint.wrong-address': '请检查提供商卡片中的 API 地址。大多数服务器的地址需要以 /v1 结尾（例如 http://127.0.0.1:11434/v1），后面不要再加其他路径。',
  'test.fail.unreachable': '无法连接到服务器。',
  'test.hint.unreachable': '请检查 API 地址和端口，并确认服务器正在运行。如果服务器在另一台电脑上，请确认本机能访问它。',
  'test.fail.timeout': '服务器没有及时响应。',
  'test.hint.timeout': '服务器可能正忙，或者大模型仍在加载。请稍等后再测试。',
  'test.fail.tls': '无法建立安全（TLS）连接。',
  'test.hint.tls': '请检查 https 地址。如果公司网关使用自己的证书，需要让本机信任该证书（NODE_EXTRA_CA_CERTS）。',
  'test.fail.proxy': '通过代理连接失败。',
  'test.hint.proxy': '请检查代理设置（HTTPS_PROXY），并把本机和局域网地址加入 NO_PROXY。',
  'test.fail.no-tool-calls': '模型没有使用提供给它的工具。',
  'test.hint.no-tool-calls': 'OS Optics 通过工具调用工作。请选择支持工具调用的模型，或在服务器上启用工具调用（vLLM 和 SGLang 需要设置工具调用解析器）。',
  'test.fail.context': '模型的上下文长度太小。',
  'test.hint.context': '对话的第一条消息就需要约 {min} 个 token。请让模型以至少 {n} 的上下文长度运行：Ollama 设置 OLLAMA_CONTEXT_LENGTH={n}，LM Studio 使用 lms load <model> --context-length {n}，vLLM 使用 --max-model-len {n}，SGLang 使用 --context-length {n}。',
  'test.context': '上下文长度：{n} 个 token',
  'test.context.has': '现在是 {n} 个 token。',
  'test.context.less': '服务器以 {n} 个 token 的上下文长度运行此模型，但提供商卡片中填写的是 {m}。较长的对话会失败，或丢失开头的内容。请在服务器上调大上下文长度，或在卡片中填写 {n}。',
  'test.fail.cut-off': '服务器的回复没有结束就中断了。',
  'test.hint.cut-off': '如果每条消息都这样结束，API 地址可能指向网页或其他服务，而不是模型。如果只发生了一次，服务器可能重启过或内存不足，请查看它的日志。',
  'test.fail.unusable': '模型的回复无法使用：内容为空，或工具调用格式无效。',
  'test.hint.unusable': '小模型偶尔会这样。如果经常发生，请选择更大的模型，或在服务器上检查工具调用和推理的设置是否适合此模型。',
  'test.fail.repeats': '模型一直重复相同的步骤而没有进展，因此已停止它的工作。',
  'test.hint.repeats': '请告诉它换一种做法，或给它更小的任务。如果经常发生，请选择更大的模型。',
  'test.fail.rate-limit': '提供商正在限制请求，或额度已用完。',
  'test.hint.rate-limit': '请等一分钟再测试，或检查账户的套餐和余额。',
  'test.fail.server': '服务器报告了错误。',
  'test.hint.server': '请等一分钟再测试；本地服务器可能仍在加载模型。如果一直出现，请查看服务器日志。',
  'test.fail.other': '测试失败。',
  'test.hint.other': '请查看下面的技术细节，或在“关于”中复制诊断信息用于技术支持。',
  'choice.heading': '你通过什么方式使用模型？',
  'choice.cloud': '云端提供商',
  'choice.cloudHint': '你有账户和 API 密钥，例如 DeepSeek。',
  'choice.gateway': '公司网关',
  'choice.gatewayHint': '公司 IT 提供的 OpenAI 兼容端点。',
  'choice.local': '本机或局域网',
  'choice.localHint': '在自己的硬件上运行 Ollama、vLLM 或 SGLang。',
  'cloud.providers': '此运行环境可设置的提供商',
  'local.server': '服务器',
  'local.step1': '先启动服务器并加载模型。',
  'local.lan': '服务器在局域网的另一台电脑上？把“API 地址”中的地址换成那台电脑的地址。',
  'local.field.route': 'Provider ID',
  'local.field.endpoint': 'API 地址',
  'local.field.api': 'API 协议',
  'local.field.key': 'API 密钥',
  'local.field.model': '模型 ID',
  'local.keyValue': '服务器 --api-key 的值；服务器不校验密钥时，填任意占位值，例如 "unused"',
  'local.context': '请让模型的上下文长度至少为 {n} 个 token，并在提供商卡片中填写同样的数值。仅第一条消息就需要约 {min} 个；上下文不够时，服务器会拒绝请求，而 Ollama 会直接截断且不提示。显存不足 24 GB 时，Ollama 默认只有 4096。设置位置：',
  'local.context.ollama': 'Ollama：在服务器的环境中设置 OLLAMA_CONTEXT_LENGTH={n}，或在其应用的设置中调整上下文长度滑块。',
  'local.context.lmstudio': 'LM Studio：加载模型时设置 Context Length，或使用 lms load <model> --context-length {n}。',
  'local.context.vllm': 'vLLM：--max-model-len {n}。SGLang：--context-length {n}。',
  'chatError.kept': '已完成的内容都已保留。模型恢复响应后，发送「继续」即可接着进行。',
  'chatError.keptLong': '已完成的内容都已保留。如果这个对话已经很长，请在新对话中继续。',
  'chatError.model': '模型设置',
  'modelRetry.waiting': 'OS Optics 正在等待模型恢复，并会自动重试。已完成的内容都已保留。',
  'modelRetry.next': '{time} 后重试。',
  'modelRetry.now': '即将重试。',
  'modelRetry.other': '要换用其他模型，请先停止，选好模型后发送「继续」。',
  'modelRetry.sent': '一次模型请求失败，已重新发送（{n} 次）。',
  'modelRetry.sentOnce': '一次模型请求失败，已重新发送。',
  'modelRetry.stopped': '一次模型请求失败，重试前的等待已结束。',
  'waiting.one': '你的消息要等当前工作结束后才会被读取，可能需要很长时间。',
  'waiting.other': '你的 {n} 条消息要等当前工作结束后才会被读取，可能需要很长时间。',
  'waiting.heldOne': '你的消息还没有被读取。助手继续工作时会读取它，发送任意消息即可继续。关闭 OS Optics 可能会删除它。',
  'waiting.heldOther': '你的 {n} 条消息还没有被读取。助手继续工作时会读取它们，发送任意消息即可继续。关闭 OS Optics 可能会删除它们。',
  'waiting.send': '立即发送',
  'waiting.sendHint': '助手会在下一步读取它。正在运行的命令和协作助手会继续运行。',
  'waiting.failed': '未能发送，请重试。',
  'copy': '复制',
  'copied': '已复制',
  'models.unavailable': '这里无法显示“模型”设置页。请打开“设置 → 模型”。',
  'begin.heading': '2. 开始工作',
  'begin.workspace': '工作区',
  'begin.new': '新建需求',
  'begin.newHint': '描述你的需求，由助手完成设计。',
  'begin.open': '打开已有设计',
  'begin.openHint': 'Zemax .zmx、CODE V .seq 或 .len 处方，或 OS Optics 项目。',
  'begin.openPrescription': '处方文件（.zmx、.seq、.len）',
  'begin.openProject': 'OS Optics 项目文件夹…',
  'begin.analyze': '分析设计',
  'begin.analyzeHint': '当前设计的光斑大小、像差和 MTF。',
  'begin.example': '查看示例',
  'begin.exampleHint': '在查看器中查看一个完整的示例设计，无需模型。',
  'begin.viewer': '显示查看器',
  'begin.viewerHint': '打开此工作区的 3D 查看器。如果工作区有起始设计，就显示它；这不是单独的示例。无需模型。',
  'begin.draftNote': '每个选项都会在对话框中放入一份草稿。在你点击发送之前，不会发送任何内容。',
  'begin.needsModel': '现在就可以准备草稿；发送需要一个可用的模型。',
  'begin.exampleUnavailable': '此工作区的查看器尚未运行，暂时无法显示。',
  'begin.pickerUnavailable': '这里无法选择文件夹；请直接在草稿中填写文件夹路径。',
  'begin.unavailable': '对话尚不可用。请刷新页面后重试。',
  'draft.pathPlaceholder': '<文件夹路径>',
  'draft.new': '新的光学设计。\n目标：\n主要要求（波长、焦距或放大率、视场、孔径或 F 数、尺寸限制）：\n约束（首选零件或材料、预算）：\n最终需要的结果（布局、性能报告、零件清单）：',
  'draft.prescription': '把我随本消息附上的镜头处方（.zmx、.seq 或 .len）导入为 OS Optics 项目，在查看器中显示，并概述其内容。暂时不要修改设计。\n文件：',
  'draft.project': '打开 {path} 中的 OS Optics 项目，在查看器中显示，并概述它的当前状态。暂时不要修改设计。',
  'draft.analyze': '分析当前设计：光斑大小、像差、MTF 以及其他与它相关的重要指标。在查看器中显示结果，不要修改设计。\n我最关心的是：',
}

/** Every refusal code the pool reports, with its user-facing sentence. */
export const REFUSAL_TEXT: Readonly<Record<PoolRefusal, keyof WorkbenchDict>> = {
  'too-large': 'refusal.too-large',
  'not-json': 'refusal.not-json',
  'not-object': 'refusal.not-object',
  'missing-url': 'refusal.missing-url',
  'not-embeddable': 'refusal.not-embeddable',
  'not-http': 'refusal.not-http',
  'not-loopback': 'refusal.not-loopback',
  'unsupported-host': 'refusal.unsupported-host',
  'no-explicit-port': 'refusal.no-explicit-port',
  'bad-port': 'refusal.bad-port',
  'credentials-in-url': 'refusal.credentials-in-url',
  'bad-url': 'refusal.bad-url',
  'unsupported-schema': 'refusal.unsupported-schema',
  'not-canonical': 'refusal.not-canonical',
  'missing-instance': 'refusal.missing-instance',
  'no-secret': 'refusal.no-secret',
  'bad-secret': 'refusal.bad-secret',
  'stale-descriptor': 'refusal.stale-descriptor',
  'wrong-instance': 'refusal.wrong-instance',
  'redirect': 'refusal.redirect',
  'navigation-blocked': 'refusal.navigation-blocked',
  'boundary-unavailable': 'refusal.boundary-unavailable',
  'host-origin': 'refusal.host-origin',
  'auth-timeout': 'refusal.auth-timeout',
  'auth-failed': 'refusal.auth-failed',
}

/**
 * The dictionary key of the sentence shown for a refusal. The raw code stays
 * visible beside it for support; an unknown code gets the generic sentence.
 * @param reason - the pool's refusal code, if any.
 * @returns a key of the workbench dictionary.
 */
export function refusalTextKey(reason: string | undefined): keyof WorkbenchDict {
  return reason !== undefined && Object.hasOwn(REFUSAL_TEXT, reason) ? REFUSAL_TEXT[reason as PoolRefusal] : 'viewer.refused'
}

/**
 * How long after the OS Optics workspace's Viewer stopped the pane says it is restarting: the launcher's Viewer start
 * timeout (VIEWER_START_TIMEOUT_S, 120 s) plus a margin. A Viewer that is not back by then is not coming back by
 * itself (the launcher may have turned it off), so the pane says what the state says.
 */
export const VIEWER_RESTART_GRACE_MS = 150_000

/**
 * Whether the pane may say the Viewer is restarting. Only the launcher restarts a Viewer, and only the OS Optics
 * workspace's (its supervisor loop); a project's Viewer the assistant started, or a Viewer turned off, is restarted by
 * nobody. So: the focused workspace is the OS Optics workspace, its Viewer was connected earlier in this page, it is
 * gone now (the endpoint file is removed meanwhile: `no-endpoint`, or `disconnected`), and not for longer than the grace.
 * @param state - pool state.
 * @param seenBefore - this workspace's Viewer reached `connected` earlier in this page.
 * @param home - the focused workspace is the OS Optics workspace.
 * @param lostForMs - how long ago it stopped being connected (undefined: unknown).
 * @returns true while a restart is to be expected.
 */
export function viewerRestarting(state: ViewerState, seenBefore: boolean, home: boolean, lostForMs: number | undefined): boolean {
  return (state === 'no-endpoint' || state === 'disconnected') && seenBefore && home
    && lostForMs !== undefined && lostForMs < VIEWER_RESTART_GRACE_MS
}

const OVERLAY_TEXT: Record<ViewerState, keyof WorkbenchDict> = {
  'no-session': 'viewer.no-session',
  'no-endpoint': 'viewer.no-endpoint',
  'refused': 'viewer.refused',
  'connecting': 'viewer.connecting',
  'connected': 'viewer.connected',
  'disconnected': 'viewer.disconnected',
}

/**
 * The pane's sentence for a Viewer state, in the user's words (no file names, no codes):
 * - `restarting` while {@link viewerRestarting} says so;
 * - `no-endpoint-project`: no Viewer for a project that is not the OS Optics workspace (it appears once the assistant
 *   runs or shows a design there), also after a project's Viewer stopped or stopped answering (nobody restarts it);
 * - otherwise the state's own sentence, none of which promises a restart.
 * @param state - pool state.
 * @param restarting - from viewerRestarting.
 * @param elsewhere - the focused workspace is known not to be the OS Optics workspace.
 * @returns the dictionary key.
 */
export function viewerOverlayKey(state: ViewerState, restarting: boolean, elsewhere: boolean): keyof WorkbenchDict {
  if (restarting) return 'viewer.restarting'
  if ((state === 'no-endpoint' || state === 'disconnected') && elsewhere) return 'viewer.no-endpoint-project'
  return OVERLAY_TEXT[state]
}

/**
 * Refusals the pool keeps trying again by itself: a Viewer that did not prove itself (in time) is reloaded with a
 * backoff while it answers (viewer-pool.ts, `decide` 'unverified'), so the pane goes refused, connecting, refused ...
 * Every other refusal holds until the endpoint file changes.
 */
export const RETRIED_REFUSALS: ReadonlySet<string> = new Set<PoolRefusal>(['auth-timeout', 'auth-failed'])

/** What the pane remembers of one workspace's Viewer since it was last connected: the last refusal and how many. */
export interface RefusalTrack {
  readonly state: ViewerState
  readonly reason?: string
  /** Refusals in a row (each entry into `refused` counts once). */
  readonly tries: number
}

/**
 * The next track after the pool's state changed (or did not). A refusal counts when the state enters `refused`; the
 * reconnection the pool tries after it (`connecting`) keeps the count; connected, or any other state, clears it.
 * Calling it again with the same state changes nothing, so a re-render does not count twice.
 * @param prev - the track so far.
 * @param state - pool state now.
 * @param reason - the refusal code now (state `refused`).
 * @returns the new track.
 */
export function trackRefusal(prev: RefusalTrack | undefined, state: ViewerState, reason: string | undefined): RefusalTrack {
  if (state === 'refused') {
    const tries = (prev?.tries ?? 0) + (prev?.state === 'refused' ? 0 : 1)
    const why = reason ?? prev?.reason
    return { state, tries, ...(why === undefined ? {} : { reason: why }) }
  }
  if (state === 'connecting' && prev !== undefined && prev.tries > 0) return { ...prev, state }
  return { state, tries: 0 }
}

/** What the Viewer pane shows: its sentence, a retry status, the way back home, and the code for support. */
export interface PaneView {
  /** The sentence (undefined: nothing over the Viewer). */
  readonly text?: keyof WorkbenchDict
  /** A retry in progress or awaited, with its count (`n`). */
  readonly retry?: { readonly key: 'viewer.retryingNow' | 'viewer.retryWaiting'; readonly n: number }
  /** What to do when retrying does not help (the OS Optics workspace only: another place has its way back home). */
  readonly hint?: 'viewer.retryHint'
  /** Offer "Back to OS Optics workspace". */
  readonly offerHome: boolean
  /** The refusal code, folded away for support. */
  readonly code?: string
}

/**
 * The pane for a Viewer state. A refused Viewer keeps its sentence through the reconnection the pool tries after it
 * (instead of flipping to "Connecting" and back every few seconds), with a retry status for the refusals the pool
 * retries. Outside the OS Optics workspace the pane always offers the way back there, as for a project without a
 * Viewer; in the OS Optics workspace a Viewer that keeps refusing gets a hint instead (quit and start again).
 * @param state - pool state.
 * @param reason - the pool's refusal code (state `refused`).
 * @param track - from trackRefusal for the focused workspace.
 * @param restarting - from viewerRestarting.
 * @param elsewhere - the focused workspace is known not to be the OS Optics workspace.
 * @param home - the focused workspace is the OS Optics workspace.
 * @returns what the pane shows.
 */
export function viewerPane(
  state: ViewerState, reason: string | undefined, track: RefusalTrack | undefined, restarting: boolean, elsewhere: boolean, home = false,
): PaneView {
  if (state === 'connected') return { offerHome: false }
  const retrying = state === 'connecting' && track !== undefined && track.tries > 0 && track.reason !== undefined
  if (state === 'refused' || retrying) {
    const code = state === 'refused' ? reason ?? track?.reason : track!.reason!
    const retried = code !== undefined && RETRIED_REFUSALS.has(code)
    const tries = track?.tries ?? 1
    return {
      text: refusalTextKey(code),
      ...(retried ? { retry: state === 'connecting' ? { key: 'viewer.retryingNow' as const, n: tries + 1 } : { key: 'viewer.retryWaiting' as const, n: Math.max(1, tries) } } : {}),
      ...(retried && home && !elsewhere ? { hint: 'viewer.retryHint' as const } : {}),
      offerHome: elsewhere,
      ...(code === undefined ? {} : { code }),
    }
  }
  return {
    text: viewerOverlayKey(state, restarting, elsewhere),
    offerHome: elsewhere && (state === 'no-endpoint' || state === 'disconnected'),
  }
}
