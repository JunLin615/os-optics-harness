# Third-party notice

`lib/os-optics-headless.mjs` includes the JSON event projection from `@deepseek-ai/dsh-headless` 0.3.0-rc.2
(`src/json-stream.ts`). The one-shot driver in `src/headless.ts` adapts that package's runner for preset-aware
sessions. The license below covers both. The progress section is included in both runtime entries.

`lib/index.js` of this package contains a prompt section adapted from `@deepseek-ai/dsh-progress-updates`
(DeepSeek Harness, `packages/context/progress-updates`, commit `4ed4fe5b48`, merged in `e5327f90c57f`). The adapted
source is `src/progress-updates.ts`: the upstream guidance sentence is kept verbatim; OS Optics adds one sentence and
limits the section to the agents the user talks to. That package is distributed under the following license.

```
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
