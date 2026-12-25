/**
 * Viewer pane strings for a project's own Viewer (contract C10, `project-viewer-pane.ts`): own source file, merged
 * into the workbench dictionary (`locales.ts`). en and zh are the runtime's required baselines.
 */
export const projectViewerEn = {
  'project.starting': 'Starting the 3D Viewer for this project…',
  'project.startingAgain': 'The 3D Viewer did not start for this project yet. OS Optics is trying again…',
  'project.slow': 'This is taking longer than usual. OS Optics is still trying.',
  'project.retry': 'Try again',
  'project.tooWide': 'The 3D Viewer does not run for a whole drive or your home folder. Add a project folder inside it as a workspace and start the conversation there.',
  'project.private': 'This folder belongs to OS Optics itself, so no 3D Viewer runs for it. Add your own project folder as a workspace.',
  'project.missing': 'This project folder is not there, or its requirements are not in it: it was moved, renamed, deleted or replaced, or its drive is not connected. The 3D Viewer starts by itself once the folder is back. If it has a new place, add it from there as a workspace.',
  'project.unprotected': 'The 3D Viewer cannot run for this project: a folder above it can be changed by other users, so the Viewer\'s private address would not stay private. Move the project into a folder only you can change and add it from there.',
  'project.off': 'The 3D Viewer cannot run for this project. The details below say why.',
  'project.failed': 'The 3D Viewer did not start for this project. Try again; if it still does not start, quit OS Optics and start it again.',
  'project.reason': 'Reason',
}

export type ProjectViewerKey = keyof typeof projectViewerEn

export const projectViewerZh: Record<ProjectViewerKey, string> = {
  'project.starting': '正在为此项目启动 3D 查看器…',
  'project.startingAgain': '3D 查看器尚未为此项目启动。OS Optics 正在重试…',
  'project.slow': '启动时间比平时更长。OS Optics 仍在尝试。',
  'project.retry': '重试',
  'project.tooWide': '3D 查看器不会为整个磁盘或你的主文件夹运行。请把其中的一个项目文件夹添加为工作区，并在那里开始对话。',
  'project.private': '此文件夹属于 OS Optics 自身，因此不会为它运行 3D 查看器。请添加你自己的项目文件夹作为工作区。',
  'project.missing': '此项目文件夹不存在，或其中没有它的需求：它已被移动、重命名、删除或替换，或者它所在的磁盘没有连接。文件夹恢复后，3D 查看器会自动启动。如果它有了新位置，请从那里把它添加为工作区。',
  'project.unprotected': '3D 查看器无法为此项目运行：它上层的某个文件夹可被其他用户更改，查看器的私有地址将无法保持私有。请把项目移到只有你能更改的文件夹中，再从那里添加。',
  'project.off': '3D 查看器无法为此项目运行。下方的详情说明了原因。',
  'project.failed': '3D 查看器未能为此项目启动。请重试；如果仍无法启动，请退出 OS Optics 并重新启动。',
  'project.reason': '原因',
}
