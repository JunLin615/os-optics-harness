// The shell's shared browser module table (dsh-client-web PLATFORM_MODULES at the pinned runtime): the build keeps
// these external (the page provides them), and everything else is bundled. One copy, used by scripts/build.mjs and
// checked against the installed runtime's own table by scripts/smoke-pin.mjs (e), which fails on any difference.
export const PLATFORM_MODULES = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis', 'zod',
  '@tanstack/react-virtual', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-dockkit',
]
