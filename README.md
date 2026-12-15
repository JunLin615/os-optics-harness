# os-optics-harness

Internal model-access integration and browser workbench for the standalone OS Optics optical design agent. [os-optics-agent](https://github.com/JunLin615/os-optics-agent) owns the customer distribution, installer and product launcher.

## Development

Start both tracks in the [OS Optics v1 development brief](docs/v1-development-brief.md) in parallel while [Kit's design tree](https://github.com/JunLin615/os-optics-kit/issues/137) is in progress.

- [Model access and LAN integration](https://github.com/JunLin615/os-optics-harness/issues/2)
- [Workbench and floating conversation prototype](https://github.com/JunLin615/os-optics-harness/issues/1)

[os-optics](https://github.com/JunLin615/os-optics) supplies optical modeling and evaluation, [os-optics-kit](https://github.com/JunLin615/os-optics-kit) supplies design tools, the Viewer and the optical-design skill, and [os-optics-lens](https://github.com/JunLin615/os-optics-lens) supplies starting prescriptions.

The DeepSeek Harness version is pinned once, as the exact `@deepseek-ai/dsh` dependency in
[`dsh/package.json`](dsh/package.json); everything else follows it. `node scripts/check-runtime-pins.mjs` checks
that the plugin, both lockfiles, the installed trees, the Node floors and the composition headers agree, and
[Changing the pinned runtime](dsh/README.md#changing-the-pinned-runtime) describes a bump and its one-command
rehearsal (`node scripts/rehearse-runtime-pin.mjs <version>`).

## License

MIT ([LICENSE](LICENSE)) for the code of this repository. The workbench plugin's built module bundles
[`yaml`](https://github.com/eemeli/yaml) (ISC); the composition patches apply to the
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) runtime (`@deepseek-ai/dsh`, MIT), which is
installed from npm and keeps its own license. The revision tagged `v1.0.0` is the one bundled in OS Optics 1.0
([os-optics-agent v1.0.0](https://github.com/JunLin615/os-optics-agent/releases/tag/v1.0.0)).

---

这里维护 OS Optics 光学智能体内部的模型接入与工作台。面向客户的独立安装包由 [os-optics-agent](https://github.com/JunLin615/os-optics-agent) 负责。
