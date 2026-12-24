# os-optics-harness

Internal model-access integration and browser workbench for the standalone OS Optics optical design agent. [os-optics-agent](https://github.com/JunLin615/os-optics-agent) owns the customer distribution, installer and product launcher.

## Development

Start both tracks in the [OS Optics v1 development brief](docs/v1-development-brief.md) in parallel while [Kit's design tree](https://github.com/JunLin615/os-optics-kit/issues/137) is in progress.

- [Model access and LAN integration](https://github.com/JunLin615/os-optics-harness/issues/2)
- [Workbench and floating conversation prototype](https://github.com/JunLin615/os-optics-harness/issues/1)

[os-optics](https://github.com/JunLin615/os-optics) supplies optical modeling and evaluation, [os-optics-kit](https://github.com/JunLin615/os-optics-kit) supplies design tools, the Viewer and the optical-design skill, and [os-optics-lens](https://github.com/JunLin615/os-optics-lens) supplies starting prescriptions.

- [`dsh/`](dsh/README.md): the runtime composition (overlays for the headless, web and desktop profiles), provider
  examples and their tests.
- [`packages/dsh-plugin-os-optics/`](packages/dsh-plugin-os-optics/README.md): the workbench plugin (Viewer, Start
  view, design mode).
- [`desktop/`](desktop/README.md): the OS Optics desktop app, a patch series over the pinned DeepSeek Harness desktop
  app, and its build interface.

The DeepSeek Harness version is pinned once, as the exact `@deepseek-ai/dsh` dependency in
[`dsh/package.json`](dsh/package.json); everything else follows it, the desktop app's upstream tag included. To move
it, follow [Changing the pinned runtime](dsh/README.md#changing-the-pinned-runtime): rehearse with
`node scripts/rehearse-runtime-pin.mjs <version>`, re-pin with `node scripts/set-runtime-pin.mjs <version>`, then
[rebase the desktop patch series](desktop/README.md#re-pinning-and-rebasing-the-series).
`node scripts/check-runtime-pins.mjs` and `node desktop/scripts/check-pin.mjs` check that everything agrees.

The hosted checks are optional and start only by hand: [CI on demand](docs/ci.md).

`node scripts/check-upstream-mains.mjs` runs the plugin with the Engine, Kit and Lens library built from their current
sources, no published package and no pin edit needed
([how](packages/dsh-plugin-os-optics/README.md#kit-integration-tests)). `node scripts/host-inputs.mjs [--pack <dir>]` prints
what this checkout gives to a build that hosts the workbench: its commit and local edits, the plugin (with `--pack` built and
packed, with its SHA-256), the composition folder and, separately, the external runtime. An ordinary change moves neither the
runtime pin nor the plugin version.

## License

MIT ([LICENSE](LICENSE)) for the code of this repository. The workbench plugin's built module bundles
[`yaml`](https://github.com/eemeli/yaml) (ISC) and a prompt section adapted from DeepSeek Harness's
`@deepseek-ai/dsh-progress-updates` (MIT, Copyright (c) 2026 DeepSeek; see
[`packages/dsh-plugin-os-optics/NOTICE.md`](packages/dsh-plugin-os-optics/NOTICE.md)); the composition patches apply to the
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) runtime (`@deepseek-ai/dsh`, MIT), which is
installed from npm and keeps its own license.

Each release tag of this repository names the revision bundled in the OS Optics release of the same version: `v1.2.0` is the
one in [os-optics-agent v1.2.0](https://github.com/JunLin615/os-optics-agent/releases/tag/v1.2.0). The workbench plugin has
its own version, recorded in [`package.json`](packages/dsh-plugin-os-optics/package.json) and
[`runtime-history.json`](packages/dsh-plugin-os-optics/runtime-history.json).

---

这里维护 OS Optics 光学智能体内部的模型接入与工作台。面向客户的独立安装包由 [os-optics-agent](https://github.com/JunLin615/os-optics-agent) 负责。
