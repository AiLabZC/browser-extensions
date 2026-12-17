(async () => {
  "use strict";

  const fixture = document.getElementById("fixture");
  const results = document.getElementById("results");
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function formula(latex, display = true) {
    const math = `<span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">${latex}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="glyph">x</span><span>2</span></span></span>`;
    return display ? `<span class="katex-display">${math}</span>` : math;
  }

  async function copy(start, end) {
    const range = document.createRange();
    range.setStart(start, 0);
    range.setEnd(end, end.length);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    window.testClipboard = null;
    document.dispatchEvent(new Event("selectionchange"));
    await pause(100);

    const root = document.getElementById("chatgpt-obsidian-clipper-root");
    const button = root.shadowRoot.getElementById("chatgpt-obsidian-clipper-button");
    if (root.hidden || button.hidden) throw new Error("复制按钮未出现");
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, composed: true }));
    const copyStart = performance.now();
    button.click();
    for (let i = 0; i < 20 && window.testClipboard === null; i += 1) await pause(10);
    window.lastCopyDurationMs = performance.now() - copyStart;
    if (window.testClipboard === null) throw new Error("复制按钮没有写入剪贴板");
    await pause(60);
    return window.testClipboard;
  }

  function expect(actual, expected) {
    if (actual !== expected) {
      throw new Error(`期望：${JSON.stringify(expected)}；实际：${JSON.stringify(actual)}`);
    }
  }

  const tests = [
    {
      name: "表格选区保留表头与单元格中的公式",
      async run() {
        fixture.innerHTML = `<p id="start">前文</p><table><tr><th>右边 ${formula("f(x)", false)}</th><th>猜测的特解</th></tr><tr><td>${formula("x^2", false)}</td><td>${formula("Ax^2+Bx+C", false)}</td></tr></table><p id="end">后文</p>`;
        expect(await copy(document.querySelector("#start").firstChild, document.querySelector("#end").firstChild), "前文\n\n| 右边 $f(x)$ | 猜测的特解 |\n| --- | --- |\n| $x^2$ | $Ax^2+Bx+C$ |\n\n后文");
      }
    },
    {
      name: "保留选中的文字和两个公式，不复制选区外的旧公式",
      async run() {
        fixture.innerHTML = `<div aria-label="对话">${formula("OLD")}
          <p id="start">第一类曲线积分</p>${formula(String.raw`\int_C f\,ds`)}
          <p>在一维曲线上，按照弧长测度积分。</p>
          <p>第二类曲线积分</p>${formula(String.raw`\int_C Pdx+Qdy`)}
          <p id="end">在有向曲线上，对微分 1-形式积分。</p></div>`;
        const actual = await copy(document.querySelector("#start").firstChild, document.querySelector("#end").firstChild);
        expect(actual, ["第一类曲线积分", "$$", String.raw`\int_C f\,ds`, "$$", "在一维曲线上，按照弧长测度积分。", "第二类曲线积分", "$$", String.raw`\int_C Pdx+Qdy`, "$$", "在有向曲线上，对微分 1-形式积分。"].join("\n"));
      }
    },
    {
      name: "对话区域内只选择文字",
      async run() {
        fixture.innerHTML = `<div aria-label="对话">${formula("OLD")}<p id="start">保留第一段</p><p id="end">保留第二段</p></div>`;
        expect(await copy(document.querySelector("#start").firstChild, document.querySelector("#end").firstChild), "保留第一段\n保留第二段");
      }
    },
    {
      name: "保留行内公式和两侧文字",
      async run() {
        fixture.innerHTML = `<div aria-label="对话">${formula("OLD")}<p id="line">前文 ${formula("x^2", false)} 后文</p></div>`;
        const line = document.querySelector("#line");
        expect(await copy(line.firstChild, line.lastChild), "前文 $x^2$ 后文");
      }
    },
    {
      name: "选区从公式内部开始时恢复完整公式",
      async run() {
        fixture.innerHTML = `<div aria-label="对话">${formula("OLD")}<p id="line">${formula("x^2", false)} 后文</p></div>`;
        const line = document.querySelector("#line");
        expect(await copy(line.querySelector(".glyph").firstChild, line.lastChild), "$x^2$ 后文");
      }
    },
    {
      name: "1500 个无关 DOM 节点下保持选区隔离与高性能耗时",
      async run() {
        const distractors = Array.from({ length: 1500 }, (_, i) =>
          `<div aria-label="操作 ${i}"><svg width="16" height="16"><path d="M0 0h10"/></svg><span>项 ${i}</span></div>`
        ).join("");
        const extraMath = Array.from({ length: 20 }, (_, i) => formula(`a_${i}+b_${i}`, false)).join(" ");
        fixture.innerHTML = `<div id="conv"><div id="outside">${distractors}${extraMath}</div><p id="p1">开始 ${formula("E=mc^2", false)}</p><p id="p2">结束 ${formula("a^2+b^2=c^2", false)}</p></div>`;
        const actual = await copy(document.querySelector("#p1").firstChild, document.querySelector("#p2").lastChild);
        expect(actual, "开始 $E=mc^2$\n结束 $a^2+b^2=c^2$");
        if (window.lastCopyDurationMs >= 40) {
          throw new Error(`复制流程耗时过长：${window.lastCopyDurationMs.toFixed(2)}ms`);
        }
      }
    },
    {
      name: "支持嵌套反引号代码块、嵌套列表与双重转义实体",
      async run() {
        fixture.innerHTML = `<div id="rich"><pre id="t7-pre"><code class="language-md">\`\`\nconst x = 1;\n\`\`\`</code></pre><ul><li>外层<ul><li>内层 <span data-latex="x &amp;#x20; + &lt;y&gt;">x</span><span id="t7-end"> 完</span></li></ul></li></ul></div>`;
        const actual = await copy(document.querySelector("#t7-pre code").firstChild, document.querySelector("#t7-end").firstChild);
        expect(actual, "````md\n``\nconst x = 1;\n```\n````\n- 外层\n  - 内层 $x + <y>$ 完");
      }
    },
    {
      name: "Gemini data-math 行内与块级公式（无 annotation）且不被外层 enable-math 类误判",
      async run() {
        fixture.innerHTML = `<div class="markdown enable-math-rendering"><p id="g-start">质能方程 <span class="math-inline" data-math="E = mc^2"><span class="katex"><span class="katex-html" aria-hidden="true">E=mc2</span></span></span> 如下：</p><div class="math-block" data-math="\\int_0^1 x^2 \\, dx"><span class="katex"><span class="katex-html" aria-hidden="true">∫x2dx</span></span></div><p id="g-end">计算结束。</p></div>`;
        const actual = await copy(document.querySelector("#g-start").firstChild, document.querySelector("#g-end").firstChild);
        expect(actual, ["质能方程 $E = mc^2$ 如下：", "$$", String.raw`\int_0^1 x^2 \, dx`, "$$", "计算结束。"].join("\n"));
      }
    },
    {
      name: "Gemini code-block 提取语言并过滤顶部装饰栏，支持块内起始选区",
      async run() {
        fixture.innerHTML = `<div id="g-code"><p id="gc-start">示例：</p><code-block class="code-block"><div class="code-block-decoration"><span>Python</span><button aria-label="Copy code"><mat-icon>content_copy</mat-icon>Copy code</button></div><div class="formatted-code-block-internal-container"><pre><code id="gc-inner">def hello():\n    return 1</code></pre></div></code-block><code-block class="code-block"><div class="code-block-decoration"><span>Code snippet</span></div><pre><code>plain()</code></pre></code-block><p id="gc-end">结束</p></div>`;
        const fullActual = await copy(document.querySelector("#gc-start").firstChild, document.querySelector("#gc-end").firstChild);
        expect(fullActual, "示例：\n```python\ndef hello():\n    return 1\n```\n```\nplain()\n```\n结束");

        const partialActual = await copy(document.querySelector("#gc-inner").firstChild, document.querySelector("#gc-end").firstChild);
        expect(partialActual, "```python\ndef hello():\n    return 1\n```\n```\nplain()\n```\n结束");
      }
    },
    {
      name: "Gemini 过滤词汇问号角标、表格操作栏、追问建议与屏幕阅读器标题",
      async run() {
        fixture.innerHTML = `<div id="g-ui"><h5 id="gu-sr" class="cdk-visually-hidden">You said 提问</h5><h6 class="cdk-visually-hidden">Gemini said</h6><p id="gu-start">提取 <response-element><expansion-link><button type="button" class="ec-anchor"><span class="ec-anchor-text">JA3/JA4 指纹</span><sup hide-from-message-actions="" aria-hidden="true" class="ec-cue hide-from-message-actions">?</sup></button></expansion-link></response-element> 特征。</p><table-block><div class="table-block"><div class="table-content"><table><thead><tr><th><span>维度</span></th><th><span>解法</span></th></tr></thead><tbody><tr><td><span><b>安全</b></span></td><td><span>TLS</span></td></tr></tbody></table></div><div hide-from-message-actions="" class="table-footer hide-from-message-actions"><button aria-label="More options"><mat-icon>more_horiz</mat-icon>Export</button></div></div></table-block><p id="gu-end">总结完毕。</p><elicitations><div hide-from-message-actions="" class="elicitations-container hide-from-message-actions"><div>如果你想继续</div><button id="gu-elicit">深挖链路</button></div></elicitations></div>`;
        const actual = await copy(document.querySelector("#gu-sr").firstChild, document.querySelector("#gu-elicit").firstChild);
        expect(actual, "提取 JA3/JA4 指纹 特征。\n\n| 维度 | 解法 |\n| --- | --- |\n| **安全** | TLS |\n\n总结完毕。");
      }
    },
    {
      name: "选区起止位于 table / tbody / tr 内部时仍还原为完整 Markdown 表格",
      async run() {
        fixture.innerHTML = `<table-block><table><thead><tr><th><span id="pt-h1">核心工程问题</span></th><th><span>主导解决岗位</span></th></tr></thead><tbody><tr><td><span id="pt-r1c1"><b>安全与信任（辨真假）</b></span></td><td><span id="pt-r1c2">安全 / 风控研发</span></td></tr><tr><td><span id="pt-r2c1"><b>高可用与容错</b></span></td><td><span id="pt-r2c2">SRE / 平台工程</span></td></tr></tbody></table></table-block>`;
        const fullInner = await copy(document.querySelector("#pt-h1").firstChild, document.querySelector("#pt-r2c2").firstChild);
        expect(fullInner, "| 核心工程问题 | 主导解决岗位 |\n| --- | --- |\n| **安全与信任（辨真假）** | 安全 / 风控研发 |\n| **高可用与容错** | SRE / 平台工程 |");

        const tbodyOnly = await copy(document.querySelector("#pt-r1c1 b").firstChild, document.querySelector("#pt-r2c2").firstChild);
        expect(tbodyOnly, "| **安全与信任（辨真假）** | 安全 / 风控研发 |\n| --- | --- |\n| **高可用与容错** | SRE / 平台工程 |");

        const singleRow = await copy(document.querySelector("#pt-r1c1 b").firstChild, document.querySelector("#pt-r1c2").firstChild);
        expect(singleRow, "| **安全与信任（辨真假）** | 安全 / 风控研发 |\n| --- | --- |");

        const singleCell = await copy(document.querySelector("#pt-r2c2").firstChild, document.querySelector("#pt-r2c2").firstChild);
        expect(singleCell, "SRE / 平台工程");
      }
    },
    {
      name: "选区起止位于列表或代码块内部时保留列表符号与代码围栏",
      async run() {
        fixture.innerHTML = `<ul><li><p id="pl-1">第一项</p></li><li><p id="pl-2">第二项</p></li></ul><code-block class="code-block"><div class="code-block-decoration"><span>Python</span></div><pre><code id="pl-code">def a():\n    return 1</code></pre></code-block>`;
        const listInner = await copy(document.querySelector("#pl-1").firstChild, document.querySelector("#pl-2").firstChild);
        expect(listInner, "- 第一项\n- 第二项");

        const codeInner = await copy(document.querySelector("#pl-code").firstChild, document.querySelector("#pl-code").firstChild);
        expect(codeInner, "```python\ndef a():\n    return 1\n```");
      }
    }
  ];

  const reports = [];
  for (const test of tests) {
    try {
      await test.run();
      reports.push({ name: test.name, passed: true });
    } catch (error) {
      reports.push({ name: test.name, passed: false, error: error.message });
    }
  }
  window.regressionResults = reports;
  results.textContent = reports.map((item) => `${item.passed ? "PASS" : "FAIL"} ${item.name}${item.error ? `\n  ${item.error}` : ""}`).join("\n");
  document.documentElement.dataset.testStatus = reports.every((item) => item.passed) ? "passed" : "failed";
})();
