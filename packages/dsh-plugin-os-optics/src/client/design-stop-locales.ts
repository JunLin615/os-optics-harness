/**
 * Strings of the "Stop all work in this conversation" bar (`DesignStopBar.tsx`; harness#53). Spread into the workbench
 * dictionary (`locales.ts`), so the bar keeps the workbench namespace; other locales fall back to English as the rest
 * of the workbench does. `{n}` is replaced by the bar. The pill shows `stop.wholeShort`;
 * its accessible name `stop.wholePill` starts with that visible label (WCAG 2.5.3, Label in Name).
 */
export const designStopEn = {
  'stop.region': 'Design team',
  'stop.teamWorking.one': 'The lead and 1 helper are working',
  'stop.teamWorking.other': 'The lead and {n} helpers are working',
  'stop.helpersStill.one': '1 helper is still working',
  'stop.helpersStill.other': '{n} helpers are still working',
  'stop.waiting.one': '1 helper is waiting for the model',
  'stop.waiting.other': '{n} helpers are waiting for the model',
  'stop.someWait.one': ' (1 helper waits for the model)',
  'stop.someWait.other': ' ({n} helpers wait for the model)',
  'stop.commands.one': '1 command is still running in the background',
  'stop.commands.other': '{n} commands are still running in the background',
  'stop.whole': 'Stop all work in this conversation',
  'stop.wholeShort': 'Stop all',
  'stop.wholePill': 'Stop all work in this conversation',
  'stop.wholeHint': 'Stops the lead and every helper still working in this conversation, and their commands, except an open Viewer and what was started in the background on purpose. Nothing is archived or deleted: the work so far stays, and your next message continues the design. "Stop generating" in the message box stops only the lead.',
  'stop.stopping': 'Stopping…',
  'stop.notStopped.one': '1 helper has not stopped yet.',
  'stop.notStopped.other': '{n} helpers have not stopped yet.',
  'stop.background.one': '1 background job still runs.',
  'stop.background.other': '{n} background jobs still run.',
  'stop.failed': 'The stop could not be sent. Try again.',
  'stop.stopped': 'All work in this conversation stopped. Send a message to continue.',
  'stop.stoppedCount.one': 'All work in this conversation stopped: 1 helper stopped. Send a message to continue.',
  'stop.stoppedCount.other': 'All work in this conversation stopped: {n} helpers stopped. Send a message to continue.',
}

export type DesignStopDict = typeof designStopEn

export const designStopZh: DesignStopDict = {
  'stop.region': '设计团队',
  'stop.teamWorking.one': '主助手和 1 个协作助手正在工作',
  'stop.teamWorking.other': '主助手和 {n} 个协作助手正在工作',
  'stop.helpersStill.one': '还有 1 个协作助手在工作',
  'stop.helpersStill.other': '还有 {n} 个协作助手在工作',
  'stop.waiting.one': '1 个协作助手正在等待模型恢复',
  'stop.waiting.other': '{n} 个协作助手正在等待模型恢复',
  'stop.someWait.one': '（其中 1 个协作助手在等待模型恢复）',
  'stop.someWait.other': '（其中 {n} 个协作助手在等待模型恢复）',
  'stop.commands.one': '还有 1 个命令在后台运行',
  'stop.commands.other': '还有 {n} 个命令在后台运行',
  'stop.whole': '停止本对话的全部工作',
  'stop.wholeShort': '全部停止',
  'stop.wholePill': '全部停止：停止本对话的全部工作',
  'stop.wholeHint': '停止此对话中的主助手和所有仍在工作的协作助手，以及它们的命令（已打开的查看器和特意在后台启动的除外）。不会归档或删除任何内容：已完成的工作都会保留，发送下一条消息即可继续设计。消息框中的“停止生成”只停止主助手。',
  'stop.stopping': '正在停止…',
  'stop.notStopped.one': '还有 1 个协作助手尚未停止。',
  'stop.notStopped.other': '还有 {n} 个协作助手尚未停止。',
  'stop.background.one': '还有 1 个后台任务仍在运行。',
  'stop.background.other': '还有 {n} 个后台任务仍在运行。',
  'stop.failed': '停止请求未能发出，请重试。',
  'stop.stopped': '本对话的全部工作已停止。发送消息即可继续。',
  'stop.stoppedCount.one': '本对话的全部工作已停止：已停止 1 个协作助手。发送消息即可继续。',
  'stop.stoppedCount.other': '本对话的全部工作已停止：已停止 {n} 个协作助手。发送消息即可继续。',
}
