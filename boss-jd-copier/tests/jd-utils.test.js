const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_SETTINGS,
  decodeBossSalary,
  normalizeKangxiRadicals,
  cleanJdText,
  cleanJobUrl,
  parseBossAttr,
  parseBossName,
  formatJd,
  mergeHistory,
} = require("../core/jd-utils.js");

test("decodeBossSalary decodes kanzhun-mix PUA digits accurately", () => {
  // Real samples captured live from zhipin.com
  assert.equal(decodeBossSalary("\uE039-\uE032\uE034K\u00B7\uE032\uE034\u85AA"), "8-13K·13薪");
  assert.equal(decodeBossSalary("\uE032\uE033-\uE033\uE031K"), "12-20K");
  assert.equal(decodeBossSalary("\uE036-\uE038K"), "5-7K");
  assert.equal(decodeBossSalary("\uE037-\uE032\uE031K"), "6-10K");
  assert.equal(decodeBossSalary("\uE038-\uE03AK"), "7-9K");
  assert.equal(decodeBossSalary("15-25K·14薪"), "15-25K·14薪");
});

test("normalizeKangxiRadicals converts radicals while preserving Chinese punctuation", () => {
  const input = "新人全程一对\u2F00带教，\u2F29\u2F69也能快速上手，优化复杂\u2F2F作台和页\u2FAF性能（Vue 3）！";
  const output = normalizeKangxiRadicals(input);
  assert.equal(output, "新人全程一对一带教，小白也能快速上手，优化复杂工作台和页面性能（Vue 3）！");
});

test("cleanJdText normalizes line endings and trims excessive blank lines", () => {
  const raw = "  岗位职责\r\n1、负责前端开发\u200B   \r\n\r\n\r\n\r\n任职要求\n2、熟悉 Vue 3  \n\n";
  assert.equal(cleanJdText(raw), "岗位职责\n1、负责前端开发\n\n任职要求\n2、熟悉 Vue 3");
});

test("cleanJobUrl strips securityId and resolves relative job_detail URLs", () => {
  const rel = "/job_detail/5e68566dafc91ecb0n173tW4EVdY.html?securityId=very-long-token&ka=foo";
  assert.equal(
    cleanJobUrl(rel),
    "https://www.zhipin.com/job_detail/5e68566dafc91ecb0n173tW4EVdY.html"
  );
  assert.equal(
    cleanJobUrl("https://www.zhipin.com/web/geek/jobs?query=vue"),
    "https://www.zhipin.com/web/geek/jobs?query=vue"
  );
});

test("parseBossAttr and parseBossName handle multiline and inline formats", () => {
  assert.deepEqual(parseBossAttr("尔维斯贸易 · 行政主管"), {
    company: "尔维斯贸易",
    bossTitle: "行政主管",
  });
  assert.deepEqual(parseBossAttr("福州昕融升信息咨询\n·\n人事HRBP"), {
    company: "福州昕融升信息咨询",
    bossTitle: "人事HRBP",
  });
  assert.deepEqual(parseBossName("李佳文\n刚刚活跃"), {
    bossName: "李佳文",
    bossActive: "刚刚活跃",
  });
  assert.deepEqual(parseBossName("林女士 在线"), {
    bossName: "林女士",
    bossActive: "在线",
  });
});

test("formatJd supports markdown, plain, desc_only, and ai_prompt formats", () => {
  const sampleJob = {
    title: "vue前端开发工程师",
    salary: "\uE032\uE033-\uE033\uE031K",
    city: "福州",
    experience: "3-5年",
    degree: "本科",
    company: "尔维斯贸易",
    companyMeta: ["0-20人", "文化艺术/娱乐"],
    bossName: "李佳文",
    bossTitle: "行政主管",
    bossActive: "刚刚活跃",
    address: "福州台江区富力中心C2栋8楼",
    keywords: ["CSS", "JavaScript", "Vue", "Vue"],
    welfare: ["五险一金", "年终奖"],
    description: "岗位职责\n1、负责前端架构\u2F2F作。",
    companyIntro: "一家专注互动产品的公司。",
    url: "/job_detail/5e68566dafc91ecb0n173tW4EVdY.html?securityId=abc",
  };

  const md = formatJd(sampleJob, { ...DEFAULT_SETTINGS, format: "markdown", includeCompanyIntro: true });
  assert.match(md, /^# vue前端开发工程师（12-20K）/);
  assert.match(md, /- \*\*公司\*\*：尔维斯贸易（0-20人 · 文化艺术\/娱乐）/);
  assert.match(md, /- \*\*岗位标签\*\*：CSS \/ JavaScript \/ Vue\n/);
  assert.match(md, /- \*\*职位链接\*\*：https:\/\/www\.zhipin\.com\/job_detail\/5e68566dafc91ecb0n173tW4EVdY\.html/);
  assert.match(md, /## 职位描述\n\n岗位职责\n1、负责前端架构工作。/);
  assert.match(md, /## 公司介绍\n\n一家专注互动产品的公司。/);

  const plain = formatJd(sampleJob, { ...DEFAULT_SETTINGS, format: "plain" });
  assert.match(plain, /^职位：vue前端开发工程师\n薪资：12-20K/);
  assert.match(plain, /【职位描述】\n岗位职责/);
  assert.doesNotMatch(plain, /## /);

  const descOnly = formatJd(sampleJob, { ...DEFAULT_SETTINGS, format: "desc_only" });
  assert.equal(descOnly, "岗位职责\n1、负责前端架构工作。");

  const ai = formatJd(sampleJob, { ...DEFAULT_SETTINGS, format: "ai_prompt" });
  assert.ok(ai.startsWith(DEFAULT_SETTINGS.aiPromptPrefix));
  assert.match(ai, /# vue前端开发工程师（12-20K）/);
});

test("mergeHistory deduplicates by clean URL and limits size", () => {
  const jobA = { title: "前端", company: "A", url: "/job_detail/aaa.html?securityId=1" };
  const jobA2 = { title: "前端", company: "A", url: "/job_detail/aaa.html?securityId=2" };
  const jobB = { title: "后端", company: "B", url: "/job_detail/bbb.html" };

  let history = mergeHistory([], jobA, "markdown", 2, 100);
  history = mergeHistory(history, jobB, "plain", 2, 200);
  history = mergeHistory(history, jobA2, "ai_prompt", 2, 300);

  assert.equal(history.length, 2);
  assert.equal(history[0].job.title, "前端");
  assert.equal(history[0].format, "ai_prompt");
  assert.equal(history[0].copiedAt, 300);
  assert.equal(history[1].job.title, "后端");
});
