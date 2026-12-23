Neutral recording for the run-observation tests. No optical result.

- `run.json`: synthetic manifest and callback events.
- `ledger.json`: written by the OS Optics Kit at commit `b80d1d460b39cb1123d12518f9eb529278205041` (os-optics-kit pull request 235) with
  OS Optics `3e28ef2984bf2907d2e1c8159f7956af7ca36e2c`. The host submitted each step that `cli.ts plan --ledger` gave as
  `next`. The lead issued the job and added a second member after the first receipt.
- `replay.json`: output of `node portfolio replay ledger.json --cuts 50 60 100` of the same Kit.
