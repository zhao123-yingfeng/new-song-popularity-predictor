import pptxgen from "pptxgenjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addSingleLineToken } from "./scripts/pptx-text-guards.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMG = (name) => path.join(__dirname, "img", name);
const OUT = path.join(__dirname, "..", "商务谈判案例分析_都挺好.pptx");

const CN = "微软雅黑";
const NUM = "Georgia";
const LAT = "Arial";

// ---------- Design tokens ----------
const P = {
  ink: "1E1B18",
  ink2: "3B352F",
  muted: "726A5F",
  hair: "D8CFC0",
  paper: "F6F2EA",
  white: "FFFFFF",
  red: "B23A2E",
  redDark: "8E2A21",
  redTint: "F3E4DF",
  redLight: "D9695C",
  teal: "1F5C63",
  tealTint: "E1ECEB",
  tealLight: "7FB6BB",
  gold: "B8894C",
  goldLight: "D9A46A",
  dark: "1B1815",
  darkSurface: "262220",
  darkLine: "423B33",
  darkText: "B7AC9C",
  cream: "EFE7DA",
};

const pptx = new pptxgen();
pptx.layout = "LAYOUT_WIDE";
pptx.author = "商务谈判案例分析";
pptx.title = "《都挺好》中苏明玉与洪氏集团的合作谈判";
pptx.subject = "商务谈判案例分析";
pptx.company = "";
pptx.lang = "zh-CN";
const S = pptx.ShapeType;

// ---------- Primitives ----------
function rect(slide, { x, y, w, h, fill, line, radius, transparency = 0, shape = S.rect }) {
  const opts = { x, y, w, h, shape };
  opts.fill = fill ? { color: fill, transparency } : { color: P.white, transparency: 100 };
  if (line) opts.line = line;
  else opts.line = { color: fill || P.white, width: 0, transparency: 100 };
  if (radius !== undefined) opts.rectRadius = radius;
  slide.addShape(shape, opts);
}

function txt(slide, text, o = {}) {
  const opts = {
    x: o.x, y: o.y, w: o.w, h: o.h,
    fontFace: o.fontFace ?? CN,
    fontSize: o.fontSize ?? 12,
    color: o.color ?? P.ink,
    bold: o.bold ?? false,
    align: o.align ?? "left",
    valign: o.valign ?? "top",
    margin: 0,
  };
  if (o.lineSpacingMultiple) opts.lineSpacingMultiple = o.lineSpacingMultiple;
  if (o.charSpacing !== undefined) opts.charSpacing = o.charSpacing;
  if (o.fit) opts.fit = o.fit;
  if (o.italic) opts.italic = true;
  slide.addText(text, opts);
}

function rich(slide, runs, o = {}) {
  const arr = runs.map((r) => {
    const t = typeof r === "string" ? r : r.text;
    const ro = typeof r === "string" ? {} : (r.options || {});
    return { text: t, options: { fontFace: CN, color: P.ink, ...ro } };
  });
  const opts = {
    x: o.x, y: o.y, w: o.w, h: o.h,
    fontFace: o.fontFace ?? CN,
    fontSize: o.fontSize ?? 12,
    color: o.color ?? P.ink,
    align: o.align ?? "left",
    valign: o.valign ?? "top",
    margin: 0,
  };
  if (o.lineSpacingMultiple) opts.lineSpacingMultiple = o.lineSpacingMultiple;
  if (o.charSpacing !== undefined) opts.charSpacing = o.charSpacing;
  slide.addText(arr, opts);
}

function token(slide, value, o = {}) {
  addSingleLineToken(slide, value, {
    fontFace: o.fontFace ?? NUM,
    fontSize: o.fontSize ?? 16,
    color: o.color ?? P.ink,
    bold: o.bold ?? true,
    align: o.align ?? "left",
    x: o.x, y: o.y, w: o.w, h: o.h,
  });
}

function header(slide, section, title, { dark = false, titleSize = 26 } = {}) {
  txt(slide, section, {
    x: 0.72, y: 0.36, w: 10, h: 0.24,
    fontSize: 9.5, color: dark ? P.goldLight : P.red, bold: true,
    charSpacing: 1.4, valign: "middle",
  });
  txt(slide, title, {
    x: 0.72, y: 0.64, w: 11.75, h: 0.6,
    fontSize: titleSize, color: dark ? P.white : P.ink, bold: true,
    valign: "middle",
  });
  rect(slide, { x: 0.72, y: 1.36, w: 11.893, h: 0.014, fill: dark ? P.darkLine : P.hair });
}

function footer(slide, page, { dark = false } = {}) {
  const col = dark ? P.darkText : P.muted;
  txt(slide, "《都挺好》商务谈判案例分析", {
    x: 0.72, y: 7.06, w: 5, h: 0.22,
    fontSize: 8.5, color: col, valign: "middle",
  });
  addSingleLineToken(slide, `${String(page).padStart(2, "0")} / 11`, {
    x: 10.813, y: 7.06, w: 1.8, h: 0.22,
    fontFace: LAT, fontSize: 8.5, color: col, align: "right", bold: false, charSpacing: 0.6,
  });
}

function page(slide, pageNo, { dark = false } = {}) {
  slide.background = { color: dark ? P.dark : P.paper };
  footer(slide, pageNo, { dark });
}

// ---------- Slide 1 · Cover ----------
{
  const s = pptx.addSlide();
  s.background = { color: P.dark };
  s.addImage({ path: IMG("cover_bg.jpg"), x: 0, y: 0, w: 13.333, h: 7.5 });

  txt(s, "商务谈判案例分析", {
    x: 0.82, y: 0.62, w: 5.2, h: 0.28,
    fontSize: 11.5, color: P.cream, bold: true, charSpacing: 2.6, valign: "middle",
  });
  rect(s, { x: 0.82, y: 1.02, w: 0.56, h: 0.04, fill: P.goldLight });

  txt(s, "《都挺好》中苏明玉\n与洪氏集团的合作谈判", {
    x: 0.82, y: 3.02, w: 6.4, h: 1.85,
    fontSize: 37, color: P.white, bold: true, lineSpacingMultiple: 1.14, valign: "top",
  });
  rect(s, { x: 0.84, y: 5.10, w: 0.52, h: 0.03, fill: P.redLight });
  txt(s, "火锅店饭局里的分配式谈判", {
    x: 0.84, y: 5.30, w: 5.6, h: 0.4,
    fontSize: 16, color: P.cream, charSpacing: 0.8, valign: "middle",
  });

  txt(s, "案例来源：电视剧《都挺好》 ｜ 商务谈判课堂案例分析", {
    x: 0.82, y: 6.62, w: 7.5, h: 0.26,
    fontSize: 10, color: P.darkText, charSpacing: 0.4, valign: "middle",
  });
  s.addNotes("开场：今天我们带来一个饭桌谈判的例子——电视剧《都挺好》中，女主苏明玉与洪氏集团的合作谈判。");
}

// ---------- Slide 2 · Background ----------
{
  const s = pptx.addSlide();
  page(s, 2);
  header(s, "01 · 前情提要", "谈判尚未开场，双方关系已经受损");

  const blocks = [
    {
      x: 0.72, accent: P.teal, role: "下游销售商", name: "众诚集团",
      note: "苏明玉所代表的一方", tint: P.tealTint,
    },
    {
      x: 7.413, accent: P.red, role: "上游供货商", name: "洪氏集团",
      note: "洪总所代表的一方", tint: P.redTint,
    },
  ];
  for (const b of blocks) {
    rect(s, { x: b.x, y: 1.58, w: 5.20, h: 1.75, fill: P.white, line: { color: P.hair, width: 0.75 } });
    rect(s, { x: b.x, y: 1.58, w: 5.20, h: 0.07, fill: b.accent });
    txt(s, b.role, {
      x: b.x + 0.28, y: 1.82, w: 3.0, h: 0.24,
      fontSize: 9.5, color: b.accent, bold: true, charSpacing: 1.4, valign: "middle",
    });
    txt(s, b.name, {
      x: b.x + 0.28, y: 2.06, w: 3.4, h: 0.52,
      fontSize: 24, color: P.ink, bold: true, valign: "middle",
    });
    txt(s, b.note, {
      x: b.x + 0.28, y: 2.66, w: 3.6, h: 0.3,
      fontSize: 11.5, color: P.muted, valign: "middle",
    });
  }
  // VS badge
  rect(s, { x: 6.307, y: 2.095, w: 0.72, h: 0.72, fill: P.ink, shape: S.ellipse });
  token(s, "VS", {
    x: 6.307, y: 2.095, w: 0.72, h: 0.72, fontFace: LAT, fontSize: 12,
    color: P.white, bold: true, align: "center",
  });

  // Timeline
  txt(s, "背景脉络", {
    x: 0.72, y: 3.62, w: 3.0, h: 0.24,
    fontSize: 9.5, color: P.muted, bold: true, charSpacing: 1.4, valign: "middle",
  });
  const steps = [
    { n: "01", tag: "起因", head: "苏明玉此前放了对方鸽子", body: "双方关系已经受损，合作尚未开始就带着旧账。" },
    { n: "02", tag: "原计划", head: "蒙总亲自赴成都", body: "原安排是自己在球场接触洪总后重谈合同，争取把合作落实下来。" },
    { n: "03", tag: "实际开场", head: "明玉登门，饭局开局", body: "苏明玉主动到对方公司等候，随后在火锅店饭局上展开谈判。" },
  ];
  const xs = [0.72, 4.817, 8.913];
  steps.forEach((st, i) => {
    const x = xs[i];
    rect(s, { x, y: 3.98, w: 3.70, h: 0.02, fill: P.hair });
    token(s, st.n, { x, y: 4.12, w: 0.68, h: 0.46, fontSize: 26, color: P.gold });
    txt(s, st.tag, {
      x: x + 0.70, y: 4.20, w: 2.2, h: 0.3,
      fontSize: 11, color: P.ink, bold: true, valign: "middle",
    });
    txt(s, st.head, {
      x, y: 4.68, w: 3.60, h: 0.32,
      fontSize: 14.5, color: P.ink, bold: true, valign: "middle",
    });
    txt(s, st.body, {
      x, y: 5.06, w: 3.52, h: 0.86,
      fontSize: 11.5, color: P.ink2, lineSpacingMultiple: 1.42,
    });
  });

  rect(s, { x: 0.72, y: 6.22, w: 11.893, h: 0.55, fill: P.ink });
  txt(s, "关系受损在先，明玉又在谈判开始前主动登门、久等不走——依赖信号已经提前释放。", {
    x: 1.02, y: 6.22, w: 11.3, h: 0.55,
    fontSize: 12, color: P.cream, valign: "middle",
  });

  s.addNotes(
    "演讲思路：今天我们带来一个饭桌谈判的例子——电视剧《都挺好》中，女主苏明玉与洪氏集团的合作谈判。在正式观看谈判过程前，我们先补充一下此次谈判发生的背景：苏明玉所代表的众诚集团与洪氏集团正在洽谈一项合作合同，此前因为苏明玉放了对方鸽子，导致二者关系已经受损。苏明玉上司蒙总的原本安排，是自己前往成都与洪总在球场接触后重新商谈合同，争取把合作落实下来。"
  );
}

// ---------- Slide 3 · Video placeholder ----------
{
  const s = pptx.addSlide();
  page(s, 3, { dark: true });
  txt(s, "02 · 视频嵌入", {
    x: 0.80, y: 0.96, w: 3.4, h: 0.26,
    fontSize: 9.5, color: P.goldLight, bold: true, charSpacing: 1.4, valign: "middle",
  });
  txt(s, "先看现场：\n火锅店里的这场谈判", {
    x: 0.80, y: 1.34, w: 3.68, h: 1.34,
    fontSize: 27, color: P.white, bold: true, lineSpacingMultiple: 1.18, valign: "top",
  });
  txt(s, "观看片段时留意：双方座位与主客关系、点菜与让利节奏、谁在掌控话题。", {
    x: 0.80, y: 3.02, w: 3.42, h: 1.30,
    fontSize: 12, color: P.darkText, lineSpacingMultiple: 1.52,
  });

  // Insert instruction panel
  rect(s, { x: 0.80, y: 5.06, w: 3.40, h: 1.26, fill: P.darkSurface, line: { color: P.darkLine, width: 0.75 } });
  txt(s, "插入视频", {
    x: 1.02, y: 5.22, w: 2.0, h: 0.24,
    fontSize: 9.5, color: P.goldLight, bold: true, charSpacing: 1.2, valign: "middle",
  });
  txt(s, "插入 → 视频 → 此设备\n拖入右侧 16:9 画框并居中铺满", {
    x: 1.02, y: 5.52, w: 3.0, h: 0.66,
    fontSize: 10.5, color: P.cream, lineSpacingMultiple: 1.45,
  });

  // 16:9 video frame
  const fx = 4.78, fy = 1.36, fw = 7.72, fh = 4.3425;
  rect(s, { x: fx, y: fy, w: fw, h: fh, fill: P.darkSurface, line: { color: "6B6156", width: 1, dashType: "dash" } });
  // corner ticks
  const tick = P.goldLight;
  const corners = [
    [fx, fy, 1, 1], [fx + fw, fy, -1, 1], [fx, fy + fh, 1, -1], [fx + fw, fy + fh, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    rect(s, { x: dx === 1 ? cx : cx - 0.36, y: dy === 1 ? cy : cy - 0.035, w: 0.36, h: 0.035, fill: tick });
    rect(s, { x: dx === 1 ? cx : cx - 0.035, y: dy === 1 ? cy : cy - 0.36, w: 0.035, h: 0.36, fill: tick });
  }
  // Play button
  const ccx = fx + fw / 2, ccy = fy + fh / 2;
  rect(s, { x: ccx - 0.48, y: ccy - 0.48, w: 0.96, h: 0.96, fill: P.red, shape: S.ellipse });
  s.addShape(S.triangle, {
    x: ccx - 0.13, y: ccy - 0.18, w: 0.30, h: 0.36,
    rotate: 90,
    fill: { color: P.white }, line: { color: P.white, width: 0, transparency: 100 },
  });
  txt(s, "视频插入位置", {
    x: ccx - 2.0, y: ccy + 0.72, w: 4.0, h: 0.36,
    fontSize: 15, color: P.cream, bold: true, align: "center", valign: "middle",
  });
  txt(s, "建议画幅 16:9 · 1920 × 1080", {
    x: ccx - 2.0, y: ccy + 1.10, w: 4.0, h: 0.28,
    fontSize: 10, color: P.darkText, align: "center", valign: "middle", charSpacing: 0.4,
  });

  // caption under frame
  txt(s, "视频片段｜苏明玉与洪氏集团合作谈判", {
    x: fx, y: 5.88, w: 5.6, h: 0.26,
    fontSize: 10.5, color: P.darkText, valign: "middle",
  });
  token(s, "16:9", {
    x: fx + fw - 1.2, y: 5.88, w: 1.2, h: 0.26, fontFace: LAT, fontSize: 10,
    color: P.darkText, bold: false, align: "right",
  });

  s.addNotes("播放苏明玉与洪氏集团火锅店谈判的视频片段。提醒同学留意：座位与主客关系、点菜与让利交锋、谁在控制节奏。插入视频方法：插入 → 视频 → 此设备，然后放到右侧 16:9 画框内。");
}

// ---------- Slide 4 · Setting ----------
{
  const s = pptx.addSlide();
  page(s, 4);
  header(s, "03 · 谈判场合", "火锅店还是方桌？场合本身就在替双方定调");

  const panels = [
    {
      x: 0.72, img: "hotpot.jpg", title: "火锅店", tag: "轻松氛围", accent: P.teal,
      body: "圆桌围坐、热气蒸腾，请客招待把谈判包装成一场随意的饭局，用来放松对方的戒备。",
    },
    {
      x: 6.993, img: "table.jpg", title: "方桌", tag: "暗含谈判意味", accent: P.red,
      body: "方正桌面、主客对坐，界线清晰、秩序分明，天然带着对峙与博弈的意味。",
    },
  ];
  for (const p of panels) {
    s.addImage({ path: IMG(p.img), x: p.x, y: 1.58, w: 5.62, h: 3.35 });
    rect(s, { x: p.x, y: 1.58, w: 5.62, h: 3.35, fill: null, line: { color: P.hair, width: 0.75 } });
    rich(s, [
      { text: p.title, options: { bold: true, color: P.ink } },
      { text: ` · ${p.tag}`, options: { bold: true, color: p.accent } },
    ], {
      x: p.x, y: 5.10, w: 5.5, h: 0.40,
      fontSize: 19, valign: "middle",
    });
    txt(s, p.body, {
      x: p.x, y: 5.58, w: 5.42, h: 0.68,
      fontSize: 11.5, color: P.ink2, lineSpacingMultiple: 1.4,
    });
  }
  // VS badge
  rect(s, { x: 6.307, y: 2.895, w: 0.72, h: 0.72, fill: P.paper, line: { color: P.hair, width: 1.25 }, shape: S.ellipse });
  token(s, "VS", {
    x: 6.307, y: 2.895, w: 0.72, h: 0.72, fontFace: LAT, fontSize: 12,
    color: P.ink, bold: true, align: "center",
  });

  // takeaway band
  rect(s, { x: 0.72, y: 6.38, w: 11.893, h: 0.50, fill: P.redTint });
  rect(s, { x: 0.72, y: 6.38, w: 0.055, h: 0.50, fill: P.red });
  txt(s, "场合即信号：氛围越“轻松”，越需要看清谁在掌握节奏。", {
    x: 0.98, y: 6.38, w: 11.3, h: 0.50,
    fontSize: 12, color: P.redDark, bold: true, valign: "middle",
  });

  s.addNotes("谈判场合的选择：火锅店（配图）——轻松氛围；方桌（配图）——暗含谈判意味。洪总选择对方难以接受的火锅节奏，用请客、招待的形式掌握场面主动权。");
}

// ---------- Slide 5 · Distributive bargaining ----------
{
  const s = pptx.addSlide();
  page(s, 5);
  header(s, "04 · 案例分析｜分配式谈判", "争夺一块固定大小的“馅饼”：让利 5 个百分点");

  // Left column: theory
  txt(s, "理论要点", {
    x: 0.72, y: 1.58, w: 2.0, h: 0.24,
    fontSize: 9.5, color: P.gold, bold: true, charSpacing: 1.4, valign: "middle",
  });
  txt(s, "分配式谈判把可分配利益视为固定大小的“馅饼”：一方多分得，另一方就相应少得，谈判围绕单一价格或条件展开拉锯，具有零和、竞争的特征。", {
    x: 0.72, y: 1.88, w: 4.55, h: 1.14,
    fontSize: 13, color: P.ink2, lineSpacingMultiple: 1.5,
  });

  const traits = [
    ["固定馅饼", "可分配利益总量既定，此消彼长"],
    ["零和竞争", "一方多分，另一方就相应少得"],
    ["单一议题", "围绕价格、折扣、让利幅度拉锯"],
  ];
  traits.forEach(([k, v], i) => {
    const y = 3.18 + i * 0.66;
    rect(s, { x: 0.72, y, w: 4.55, h: 0.016, fill: P.hair });
    rich(s, [
      { text: k, options: { bold: true, color: P.teal } },
      { text: `　${v}`, options: { color: P.ink2 } },
    ], {
      x: 0.72, y: y + 0.12, w: 4.55, h: 0.40,
      fontSize: 12, valign: "middle",
    });
  });

  // typical issues callout
  rect(s, { x: 0.72, y: 5.38, w: 0.05, h: 0.92, fill: P.red });
  txt(s, "典型议题", {
    x: 0.98, y: 5.36, w: 2.0, h: 0.24,
    fontSize: 9.5, color: P.red, bold: true, charSpacing: 1.2, valign: "middle",
  });
  txt(s, "价格、折扣、让利幅度等此消彼长的条款。", {
    x: 0.98, y: 5.66, w: 4.1, h: 0.56,
    fontSize: 11.5, color: P.ink2, lineSpacingMultiple: 1.4,
  });

  // Right evidence panel
  const px = 5.62, py = 1.58, pw = 6.993, ph = 5.0;
  rect(s, { x: px, y: py, w: pw, h: ph, fill: P.white, line: { color: P.hair, width: 0.75 } });
  txt(s, "本场核心交锋", {
    x: 6.02, y: 1.82, w: 3.0, h: 0.24,
    fontSize: 9.5, color: P.red, bold: true, charSpacing: 1.4, valign: "middle",
  });
  token(s, "5", { x: 5.96, y: 2.00, w: 0.86, h: 0.98, fontFace: NUM, fontSize: 68, color: P.red });
  txt(s, "个百分点", {
    x: 6.84, y: 2.32, w: 2.0, h: 0.48,
    fontSize: 22, color: P.ink, bold: true, valign: "middle",
  });
  txt(s, "洪总提出的让利要求", {
    x: 6.86, y: 2.86, w: 2.6, h: 0.26,
    fontSize: 10.5, color: P.muted, valign: "middle",
  });
  txt(s, "让利越多，\n众诚的利润空间就越小。", {
    x: 9.30, y: 2.28, w: 2.91, h: 0.92,
    fontSize: 12.5, color: P.ink2, align: "right", lineSpacingMultiple: 1.42, valign: "middle",
  });

  // fixed-pie bar
  txt(s, "固定利益“馅饼”示意", {
    x: 6.02, y: 3.50, w: 3.2, h: 0.22,
    fontSize: 9, color: P.muted, charSpacing: 1, valign: "middle",
  });
  rect(s, { x: 6.02, y: 3.80, w: 4.64, h: 0.66, fill: P.teal });
  rect(s, { x: 10.66, y: 3.80, w: 1.55, h: 0.66, fill: P.red });
  rect(s, { x: 10.615, y: 3.80, w: 0.05, h: 0.66, fill: P.white });
  txt(s, "众诚利润空间", {
    x: 6.02, y: 3.80, w: 4.64, h: 0.66,
    fontSize: 11.5, color: P.white, bold: true, align: "center", valign: "middle", charSpacing: 0.6,
  });
  txt(s, "让利幅度", {
    x: 10.66, y: 3.80, w: 1.55, h: 0.66,
    fontSize: 10.5, color: P.white, bold: true, align: "center", valign: "middle",
  });
  txt(s, "让利每多一分  →  众诚利润就少一分", {
    x: 6.02, y: 4.56, w: 6.19, h: 0.26,
    fontSize: 10.5, color: P.red, bold: true, valign: "middle",
  });

  rect(s, { x: 6.02, y: 4.96, w: 6.19, h: 0.014, fill: P.hair });
  txt(s, "洪总要求让利五个百分点；让利越多，众诚的利润空间就越小，双方在同一块固定利益上此消彼长，属于典型的分配式价格谈判。", {
    x: 6.02, y: 5.10, w: 6.19, h: 0.60,
    fontSize: 12, color: P.ink2, lineSpacingMultiple: 1.45,
  });
  rich(s, [
    { text: "明玉一方没有通过议题交换、长期合作价值等方式把利益“做大”，而是在对方划定的价格区间内", options: { color: P.ink2 } },
    { text: "被动应对", options: { color: P.red, bold: true } },
    { text: "。", options: { color: P.ink2 } },
  ], {
    x: 6.02, y: 5.80, w: 6.19, h: 0.62,
    fontSize: 12, lineSpacingMultiple: 1.45,
  });

  s.addNotes("分配式谈判把可分配利益视为固定大小的“馅饼”，一方多分得，另一方就相应少得，谈判围绕单一价格或条件展开拉锯，具有零和、竞争的特征。典型议题是价格、折扣、让利幅度等此消彼长的条款。这场谈判的核心交锋就是“让利几个百分点”。洪总要求五个百分点，让利越多，众诚的利润空间就越小，双方在这一固定利益上此消彼长，属于典型的分配式价格谈判；明玉一方没有通过议题交换、长期合作价值等方式把利益“做大”，而是在对方划定的价格区间内被动应对。");
}

// ---------- Slide 6 · BATNA ----------
{
  const s = pptx.addSlide();
  page(s, 6);
  header(s, "05 · 案例分析｜替代方案与议价筹码", "谁更不怕谈崩，谁就更有议价底气");

  // definition band
  rect(s, { x: 0.72, y: 1.55, w: 11.893, h: 0.78, fill: "EFE9DD" });
  rect(s, { x: 0.72, y: 1.55, w: 0.055, h: 0.78, fill: P.teal });
  rich(s, [
    { text: "BATNA（最佳替代方案）", options: { bold: true, color: P.teal } },
    { text: "：谈判破裂时一方可采取的最佳替代方案，也就是“谈不成我怎么办”。", options: { color: P.ink2 } },
  ], {
    x: 0.98, y: 1.55, w: 11.35, h: 0.78,
    fontSize: 12.5, valign: "middle",
  });

  const cols = [
    {
      x: 0.72, accent: P.red, title: "洪总的筹码", meta: "需求判断 / 成交意愿 / 替代口径",
      items: [
        ["需求判断", "判断众诚有合作需求，在心理上占据主动。"],
        ["成交意愿", "明玉主动登门、久等不走，已经暴露了较强的成交意愿。"],
        ["替代口径", "掌握“与鎏金合作”这一对外口径（实际为烟雾弹），表面上保留了其他合作选择，因此议价姿态强硬。"],
      ],
    },
    {
      x: 6.833, accent: P.teal, title: "明玉一方的判断失误", meta: "替代选择 / 退路 / 意愿信号",
      items: [
        ["替代选择", "以等待和诚意争取机会，却没有评估洪总的真实替代选择。"],
        ["退路失守", "没有守住“谈不拢就由公司层面继续沟通”的退路。"],
        ["意愿透支", "过早、过度地表达成交意愿，削弱了己方 BATNA 的可信度，使对方相信众诚不会轻易退出。"],
      ],
    },
  ];
  cols.forEach((c) => {
    rect(s, { x: c.x, y: 2.62, w: 0.09, h: 0.30, fill: c.accent });
    txt(s, c.title, {
      x: c.x + 0.20, y: 2.56, w: 3.4, h: 0.38,
      fontSize: 17, color: c.accent, bold: true, valign: "middle",
    });
    txt(s, c.meta, {
      x: c.x + 3.0, y: 2.62, w: 2.6, h: 0.26,
      fontSize: 9.5, color: P.muted, align: "right", valign: "middle",
    });
    rect(s, { x: c.x, y: 3.08, w: 5.78, h: 0.016, fill: P.hair });
    c.items.forEach(([t, d], i) => {
      const y = 3.22 + i * 0.94;
      token(s, `0${i + 1}`, { x: c.x, y: y + 0.02, w: 0.58, h: 0.32, fontSize: 17, color: c.accent });
      txt(s, t, {
        x: c.x + 0.64, y, w: 4.9, h: 0.30,
        fontSize: 12.5, color: P.ink, bold: true, valign: "middle",
      });
      txt(s, d, {
        x: c.x + 0.64, y: y + 0.32, w: 5.09, h: 0.58,
        fontSize: 11, color: P.ink2, lineSpacingMultiple: 1.38,
      });
    });
  });

  rect(s, { x: 0.72, y: 6.30, w: 11.893, h: 0.52, fill: P.ink });
  txt(s, "结果：一方筹码被高估，一方退路被放弃——议价天平由此倾斜。", {
    x: 1.02, y: 6.30, w: 11.3, h: 0.52,
    fontSize: 12.5, color: P.cream, valign: "middle",
  });

  s.addNotes("BATNA 替代方案与议价筹码指谈判破裂时一方可采取的最佳替代方案，也就是“谈不成我怎么办”。洪总的筹码：他判断众诚有合作需求，而明玉主动登门、久等不走，已经暴露了较强的成交意愿；同时他掌握“与鎏金合作”这一对外口径（实际为烟雾弹），表面上保留了其他合作选择，因此议价姿态强硬。明玉一方的判断失误：她以等待和诚意争取机会，却没有评估洪总的真实替代选择，也没有守住“谈不拢就由公司层面继续沟通”的退路；过早、过度地表达成交意愿，削弱了己方 BATNA 的可信度，使对方相信众诚不会轻易退出。");
}

// ---------- Slide 7 · Negotiation power ----------
{
  const s = pptx.addSlide();
  page(s, 7);
  header(s, "06 · 案例分析｜谈判权力", "谈判权力不只看职位，更看谁更依赖谁");

  txt(s, "谈判权力并非只来自职位高低，更多来自双方对彼此的依赖程度。", {
    x: 0.72, y: 1.55, w: 11.6, h: 0.32,
    fontSize: 13, color: P.ink2, valign: "middle",
  });

  const panels = [
    {
      x: 0.72, accent: P.teal, tint: P.tealTint,
      label: "众诚 · 苏明玉", name: "销售负责人", sigLabel: "行为信号",
      signals: ["主动到对方公司等候", "连续等待，久等不走", "饭局上勉强迁就"],
      boxLabel: "被洪总一方解读为", boxText: "“众诚更想成交”",
    },
    {
      x: 7.413, accent: P.red, tint: P.redTint,
      label: "洪氏集团 · 洪总", name: "掌握主动权", sigLabel: "控制的事项",
      signals: ["安排会面时间", "选择饭局与节奏", "决定是否继续谈"],
      boxLabel: "由此形成", boxText: "节奏与去留的决定权",
    },
  ];
  panels.forEach((p) => {
    rect(s, { x: p.x, y: 2.14, w: 5.20, h: 3.86, fill: P.white, line: { color: P.hair, width: 0.75 } });
    rect(s, { x: p.x, y: 2.14, w: 5.20, h: 0.07, fill: p.accent });
    const ix = p.x + 0.30;
    txt(s, p.label, {
      x: ix, y: 2.38, w: 3.8, h: 0.24,
      fontSize: 9.5, color: p.accent, bold: true, charSpacing: 1.4, valign: "middle",
    });
    txt(s, p.name, {
      x: ix, y: 2.62, w: 4.4, h: 0.42,
      fontSize: 19, color: P.ink, bold: true, valign: "middle",
    });
    txt(s, p.sigLabel, {
      x: ix, y: 3.14, w: 3.0, h: 0.24,
      fontSize: 9.5, color: P.muted, bold: true, charSpacing: 1.2, valign: "middle",
    });
    p.signals.forEach((sig, i) => {
      const y = 3.48 + i * 0.38;
      rect(s, { x: ix, y: y + 0.085, w: 0.075, h: 0.075, fill: p.accent });
      txt(s, sig, {
        x: ix + 0.20, y: y, w: 4.3, h: 0.28,
        fontSize: 12.5, color: P.ink, valign: "middle",
      });
    });
    rect(s, { x: ix - 0.05, y: 4.74, w: 4.70, h: 0.96, fill: p.tint });
    txt(s, p.boxLabel, {
      x: ix + 0.16, y: 4.86, w: 3.4, h: 0.24,
      fontSize: 9.5, color: P.muted, bold: true, charSpacing: 1.0, valign: "middle",
    });
    txt(s, p.boxText, {
      x: ix + 0.16, y: 5.12, w: 4.4, h: 0.42,
      fontSize: 16, color: p.accent, bold: true, valign: "middle",
    });
  });

  // Power tilt arrow
  txt(s, "权力倾斜", {
    x: 5.83, y: 3.58, w: 1.48, h: 0.26,
    fontSize: 10.5, color: P.red, bold: true, align: "center", valign: "middle", charSpacing: 0.8,
  });
  rect(s, { x: 6.04, y: 3.96, w: 1.06, h: 0.32, fill: P.gold, shape: S.rightArrow });

  rect(s, { x: 0.72, y: 6.18, w: 11.893, h: 0.62, fill: P.ink });
  txt(s, "尽管明玉拥有销售负责人身份，但在这场具体谈判中，她的依赖信号强于对方，权力对比向洪总倾斜。", {
    x: 1.02, y: 6.18, w: 11.3, h: 0.62,
    fontSize: 12.5, color: P.cream, valign: "middle",
  });

  s.addNotes("谈判权力并非只来自职位高低，更多来自双方对彼此的依赖程度。明玉主动到对方公司等候、连续等待、饭局上勉强迁就，这些行为在洪总一方被解读为“众诚更想成交”。尽管明玉在公司有销售负责人身份，但在这场具体谈判中，她的依赖信号强于对方；洪总则掌握安排会面时间、选择饭局、决定是否继续谈的主动权，双方权力对比向洪总倾斜。");
}

// ---------- Slide 8 · Information asymmetry ----------
{
  const s = pptx.addSlide();
  page(s, 8);
  header(s, "07 · 案例分析｜信息不对称", "对手握着“烟雾弹”，明玉在信息盲区里先亮了底牌");

  rect(s, { x: 0.72, y: 1.55, w: 11.893, h: 0.64, fill: "EFE9DD" });
  rect(s, { x: 0.72, y: 1.55, w: 0.055, h: 0.64, fill: P.teal });
  rich(s, [
    { text: "信息不对称", options: { bold: true, color: P.teal } },
    { text: "：谈判双方掌握的信息量不一致；掌握关键信息的一方可以利用对方的不知情设定议题、抬高要价。", options: { color: P.ink2 } },
  ], {
    x: 0.98, y: 1.55, w: 11.35, h: 0.64,
    fontSize: 12.5, valign: "middle",
  });

  const cards = [
    {
      x: 0.72, accent: P.red, label: "洪总掌握的信息", boldLast: false,
      items: ["“与鎏金合作”只是烟雾弹，并非真实替代", "众诚有明确的合作需求", "明玉主动登门、久等不走"],
    },
    {
      x: 7.313, accent: P.teal, label: "明玉的认知盲区", boldLast: true,
      items: ["不知道“与鎏金合作”只是烟雾弹", "误判了洪氏与洪总的真实处境", "谈判开局即处于信息劣势"],
    },
  ];
  cards.forEach((c) => {
    rect(s, { x: c.x, y: 2.42, w: 5.30, h: 2.10, fill: P.white, line: { color: P.hair, width: 0.75 } });
    rect(s, { x: c.x, y: 2.42, w: 5.30, h: 0.065, fill: c.accent });
    txt(s, c.label, {
      x: c.x + 0.28, y: 2.60, w: 4.5, h: 0.26,
      fontSize: 10.5, color: c.accent, bold: true, charSpacing: 1.2, valign: "middle",
    });
    c.items.forEach((it, i) => {
      const y = 2.96 + i * 0.38;
      const isLast = i === c.items.length - 1;
      const emphasize = c.boldLast && isLast;
      rect(s, { x: c.x + 0.28, y: y + 0.085, w: 0.075, h: 0.075, fill: emphasize ? P.red : c.accent });
      txt(s, emphasize ? `→ ${it}` : it, {
        x: c.x + 0.48, y, w: 4.62, h: 0.28,
        fontSize: 12.5, color: emphasize ? P.red : P.ink, bold: emphasize, valign: "middle",
      });
    });
  });

  // info gap badge
  rect(s, { x: 6.235, y: 2.99, w: 0.86, h: 0.86, fill: P.red, shape: S.ellipse });
  txt(s, "信息差", {
    x: 6.235, y: 2.99, w: 0.86, h: 0.86,
    fontSize: 11, color: P.white, bold: true, align: "center", valign: "middle",
  });

  // Action chain
  txt(s, "行动越位｜未经公司安排的直接登门", {
    x: 0.72, y: 4.78, w: 6.0, h: 0.24,
    fontSize: 10, color: P.red, bold: true, charSpacing: 1.2, valign: "middle",
  });
  const chain = [
    { x: 0.72, n: "01 行为", t: "未经公司层面安排，直接登门" },
    { x: 4.85, n: "02 信号", t: "提前释放“众诚示弱”的信号" },
    { x: 8.98, n: "03 后果", t: "蒙总出面时失去回旋空间" },
  ];
  chain.forEach((c) => {
    rect(s, { x: c.x, y: 5.08, w: 3.55, h: 0.88, fill: P.white, line: { color: P.hair, width: 0.75 } });
    txt(s, c.n, {
      x: c.x + 0.24, y: 5.20, w: 2.0, h: 0.24,
      fontSize: 9.5, color: P.red, bold: true, charSpacing: 1.0, valign: "middle",
    });
    txt(s, c.t, {
      x: c.x + 0.24, y: 5.48, w: 3.12, h: 0.36,
      fontSize: 12.5, color: P.ink, bold: true, valign: "middle",
    });
  });
  rect(s, { x: 4.39, y: 5.38, w: 0.34, h: 0.28, fill: P.gold, shape: S.rightArrow });
  rect(s, { x: 8.52, y: 5.38, w: 0.34, h: 0.28, fill: P.gold, shape: S.rightArrow });

  rect(s, { x: 0.72, y: 6.16, w: 11.893, h: 0.62, fill: P.ink });
  txt(s, "谈判开局的信息劣势与行动越位，是这场失利的重要原因。", {
    x: 1.02, y: 6.16, w: 11.3, h: 0.62,
    fontSize: 12.5, color: P.cream, valign: "middle",
  });

  s.addNotes("信息不对称指谈判双方掌握的信息量不一致；掌握关键信息的一方可以利用对方的不知情设定议题、抬高要价。明玉并不掌握洪氏与鎏金合作只是烟雾弹这一信息，误判了对方的真实处境；同时她未经公司层面安排直接登门，等于提前释放了众诚示弱的信号，使后续蒙总出面时失去回旋空间。谈判开局的信息劣势与行动越位，是这场失利的重要原因。");
}

// ---------- Slide 9 · Hong's tactics ----------
{
  const s = pptx.addSlide();
  page(s, 9);
  header(s, "08 · 谈判策略得失｜洪总一方", "洪总：用节奏控制与情绪博弈掌握主动");

  const colX = { tactic: 1.30, action: 3.45, intent: 10.15 };
  txt(s, "策略", {
    x: 0.72, y: 1.58, w: 2.0, h: 0.24,
    fontSize: 9.5, color: P.muted, bold: true, charSpacing: 1.4, valign: "middle",
  });
  txt(s, "具体做法", {
    x: colX.action, y: 1.58, w: 2.0, h: 0.24,
    fontSize: 9.5, color: P.muted, bold: true, charSpacing: 1.4, valign: "middle",
  });
  txt(s, "意图", {
    x: colX.intent, y: 1.58, w: 1.5, h: 0.24,
    fontSize: 9.5, color: P.muted, bold: true, charSpacing: 1.4, valign: "middle",
  });
  rect(s, { x: 0.72, y: 1.92, w: 11.893, h: 0.016, fill: P.ink });

  const rows = [
    { n: "01", tactic: "拖延与冷遇", action: "先不接见、让对方久等", intent: "测试对方耐心与成交意愿" },
    { n: "02", tactic: "饭局主导", action: "选择对方难以接受的火锅节奏，用请客、招待的形式掌握场面主动权", intent: "掌握场面主动权" },
    { n: "03", tactic: "转移议题", action: "在对方反复想谈合作条件时，用饭局话题回避实质磋商", intent: "压低对方报价节奏" },
    { n: "04", tactic: "先试探后报价", action: "先提“挖人”，确认对方立场后再抛出五个百分点的要价", intent: "试探立场后再提价" },
  ];
  const y0 = 1.98, rh = 1.02;
  rows.forEach((r, i) => {
    const top = y0 + i * rh;
    rect(s, { x: 0.72, y: top, w: 11.893, h: 0.014, fill: P.hair });
    token(s, r.n, { x: 0.72, y: top + 0.27, w: 0.62, h: 0.44, fontSize: 22, color: P.red });
    txt(s, r.tactic, {
      x: colX.tactic, y: top + 0.25, w: 2.08, h: 0.48,
      fontSize: 16.5, color: P.ink, bold: true, valign: "middle",
    });
    txt(s, r.action, {
      x: colX.action, y: top + 0.12, w: 6.45, h: 0.78,
      fontSize: 12, color: P.ink2, lineSpacingMultiple: 1.36, valign: "middle",
    });
    txt(s, r.intent, {
      x: colX.intent, y: top + 0.12, w: 2.46, h: 0.78,
      fontSize: 11.5, color: P.red, bold: true, valign: "middle",
    });
  });
  rect(s, { x: 0.72, y: y0 + rows.length * rh, w: 11.893, h: 0.016, fill: P.hair });

  rect(s, { x: 0.72, y: 6.26, w: 11.893, h: 0.52, fill: P.redTint });
  rect(s, { x: 0.72, y: 6.26, w: 0.055, h: 0.52, fill: P.red });
  txt(s, "四招连用，把谈判节奏从“谈条件”拖成“耗耐心”。", {
    x: 0.98, y: 6.26, w: 11.3, h: 0.52,
    fontSize: 12, color: P.redDark, bold: true, valign: "middle",
  });

  s.addNotes("洪总一方：节奏控制与情绪博弈。拖延与冷遇：先不接见、让对方久等，测试对方耐心与成交意愿。饭局主导：选择对方难以接受的火锅节奏，用请客、招待的形式掌握场面主动权。转移议题：在对方反复想谈合作条件时，用饭局话题回避实质磋商，压低对方报价节奏。先试探后报价：先提挖人，确认对方立场后再抛出五个百分点的要价。");
}

// ---------- Slide 10 · Mingyu's tactics ----------
{
  const s = pptx.addSlide();
  page(s, 10);
  header(s, "09 · 谈判策略得失｜明玉一方", "明玉：诚意表达充分，谈判筹码失当");

  // Merits panel
  rect(s, { x: 0.72, y: 1.58, w: 6.05, h: 1.30, fill: P.white, line: { color: P.hair, width: 0.75 } });
  rect(s, { x: 0.72, y: 1.58, w: 6.05, h: 0.07, fill: P.teal });
  txt(s, "可取之处", {
    x: 0.98, y: 1.74, w: 2.0, h: 0.24,
    fontSize: 11, color: P.teal, bold: true, charSpacing: 1.4, valign: "middle",
  });
  txt(s, "态度坚定、不轻易离开；面对刁难保持职业礼貌，体现了合作诚意。", {
    x: 0.98, y: 2.06, w: 5.52, h: 0.64,
    fontSize: 12, color: P.ink2, lineSpacingMultiple: 1.42, valign: "middle",
  });

  // Problems panel
  rect(s, { x: 0.72, y: 3.02, w: 6.05, h: 3.52, fill: P.white, line: { color: P.hair, width: 0.75 } });
  rect(s, { x: 0.72, y: 3.02, w: 6.05, h: 0.07, fill: P.red });
  txt(s, "主要问题", {
    x: 0.98, y: 3.17, w: 2.0, h: 0.24,
    fontSize: 11, color: P.red, bold: true, charSpacing: 1.4, valign: "middle",
  });
  const problems = [
    "把“赔罪和情绪安抚”当成了主要谈判手段，没有把话题引向合同利益与客观标准；",
    "以自我牺牲（勉强吃辣、饮酒）证明诚意，却没有换取对等的条件回报；",
    "在信息和授权不足的情况下先行接触，削弱了公司层面的谈判地位。",
  ];
  problems.forEach((p, i) => {
    const top = 3.52 + i * 0.94;
    if (i > 0) rect(s, { x: 0.98, y: top - 0.12, w: 5.53, h: 0.012, fill: P.hair });
    rect(s, { x: 1.00, y: top + 0.10, w: 0.075, h: 0.075, fill: P.red });
    txt(s, p, {
      x: 1.22, y: top, w: 5.25, h: 0.66,
      fontSize: 12.5, color: P.ink2, lineSpacingMultiple: 1.45,
    });
  });

  // Right dark panel: principled negotiation contrast
  rect(s, { x: 7.05, y: 1.58, w: 5.56, h: 4.96, fill: P.ink });
  const ix = 7.43;
  txt(s, "对照理论", {
    x: ix, y: 1.80, w: 2.5, h: 0.24,
    fontSize: 9.5, color: P.goldLight, bold: true, charSpacing: 1.6, valign: "middle",
  });
  txt(s, "原则型谈判", {
    x: ix, y: 2.04, w: 4.5, h: 0.42,
    fontSize: 20, color: P.white, bold: true, valign: "middle",
  });
  const principles = ["区分人与问题", "关注背后的利益", "以客观标准衡量分歧"];
  principles.forEach((it, i) => {
    const top = 2.66 + i * 0.56;
    rect(s, { x: ix, y: top, w: 4.80, h: 0.012, fill: P.darkLine });
    token(s, `0${i + 1}`, { x: ix, y: top + 0.13, w: 0.44, h: 0.30, fontSize: 13, color: P.goldLight });
    txt(s, it, {
      x: ix + 0.50, y: top + 0.10, w: 4.2, h: 0.36,
      fontSize: 13.5, color: P.cream, bold: true, valign: "middle",
    });
  });
  rect(s, { x: ix, y: 4.34, w: 4.80, h: 0.012, fill: P.darkLine });

  rect(s, { x: ix, y: 4.62, w: 4.80, h: 1.66, fill: P.darkSurface });
  rect(s, { x: ix, y: 4.62, w: 0.05, h: 1.66, fill: P.goldLight });
  txt(s, "本场对照", {
    x: ix + 0.24, y: 4.76, w: 2.0, h: 0.24,
    fontSize: 9.5, color: P.goldLight, bold: true, charSpacing: 1.2, valign: "middle",
  });
  rich(s, [
    { text: "明玉一方始终停留在修复关系和表达歉意，未能把争议转化为可协商的商业条款——这一点可作为原则型谈判的", options: { color: P.cream } },
    { text: "反面对照", options: { color: P.goldLight, bold: true } },
    { text: "。", options: { color: P.cream } },
  ], {
    x: ix + 0.24, y: 5.04, w: 4.36, h: 1.08,
    fontSize: 11.5, lineSpacingMultiple: 1.55,
  });

  s.addNotes("明玉一方：诚意表达与筹码失当。可取之处：态度坚定、不轻易离开，面对刁难保持职业礼貌，体现了合作诚意。主要问题：把“赔罪和情绪安抚”当成了主要谈判手段，没有把话题引向合同利益与客观标准；以自我牺牲（勉强吃辣、饮酒）证明诚意，却没有换取对等的条件回报；在信息和授权不足的情况下先行接触，削弱了公司层面的谈判地位。对照原则型谈判：原则型谈判主张区分人与问题、关注背后利益、以客观标准衡量分歧。本场明玉一方始终停留在修复关系和表达歉意，未能把争议转化为可协商的商业条款；这一点可作为原则型谈判的反面对照。");
}

// ---------- Slide 11 · Summary ----------
{
  const s = pptx.addSlide();
  page(s, 11, { dark: true });

  // subtle motif
  s.addShape(S.ellipse, {
    x: 11.35, y: -1.25, w: 3.6, h: 3.6,
    fill: { color: P.dark, transparency: 100 },
    line: { color: "3A332C", width: 1 },
  });

  txt(s, "10 · 案例总结", {
    x: 0.72, y: 0.42, w: 5.0, h: 0.26,
    fontSize: 9.5, color: P.goldLight, bold: true, charSpacing: 1.5, valign: "middle",
  });
  rich(s, [
    { text: "这不是一次成功的商务磋商，而是一场", options: { color: P.white } },
    { text: "失利", options: { color: P.redLight } },
  ], {
    x: 0.72, y: 0.82, w: 11.3, h: 0.62,
    fontSize: 30.5, bold: true, valign: "middle",
  });
  rect(s, { x: 0.72, y: 1.62, w: 11.893, h: 0.014, fill: P.darkLine });

  txt(s, "失利并非单点失误，而是三层问题叠加：", {
    x: 0.72, y: 1.78, w: 8.0, h: 0.28,
    fontSize: 12, color: P.darkText, valign: "middle",
  });

  const causes = [
    ["01", "信息判断失误", "误判“鎏金合作”的真相，也误判了对方的真实处境。"],
    ["02", "需求信号过早暴露", "主动登门、久等不走、勉强迁就，让“众诚更想成交”成为对方的判断。"],
    ["03", "手段与目标脱节", "停留在修复关系与表达歉意，没能把争议转化为可协商的商业条款。"],
  ];
  const xs = [0.72, 4.817, 8.913];
  causes.forEach(([n, title, desc], i) => {
    const x = xs[i];
    rect(s, { x, y: 2.26, w: 3.70, h: 0.016, fill: "6B5741" });
    token(s, n, { x, y: 2.40, w: 0.68, h: 0.42, fontSize: 24, color: P.redLight });
    txt(s, title, {
      x, y: 2.90, w: 3.70, h: 0.34,
      fontSize: 15.5, color: P.white, bold: true, valign: "middle",
    });
    txt(s, desc, {
      x, y: 3.32, w: 3.52, h: 0.76,
      fontSize: 11.5, color: P.darkText, lineSpacingMultiple: 1.46,
    });
  });

  rect(s, { x: 0.72, y: 4.38, w: 11.893, h: 0.014, fill: P.darkLine });

  const outcomes = [
    {
      x: 0.72, name: "洪总一方", color: P.redLight,
      line1: "节奏控制 + 信息优势",
      line2: "→ 全程掌握谈判主动",
    },
    {
      x: 6.90, name: "明玉一方", color: P.tealLight,
      line1: "展现耐心与诚意，但未守住替代方案和谈判地位",
      line2: "→ 公司在后续合作中被迫让利",
    },
  ];
  outcomes.forEach((o) => {
    txt(s, o.name, {
      x: o.x, y: 4.60, w: 2.0, h: 0.24,
      fontSize: 10.5, color: o.color, bold: true, charSpacing: 1.4, valign: "middle",
    });
    txt(s, o.line1, {
      x: o.x, y: 4.92, w: 5.70, h: 0.36,
      fontSize: 13, color: P.cream, valign: "middle",
    });
    txt(s, o.line2, {
      x: o.x, y: 5.32, w: 5.70, h: 0.38,
      fontSize: 14, color: P.goldLight, bold: true, valign: "middle",
    });
  });

  rect(s, { x: 0.72, y: 6.26, w: 0.055, h: 0.46, fill: P.red });
  txt(s, "启示：诚意需要筹码支撑，谈判手段必须服务于商业目标。", {
    x: 0.98, y: 6.26, w: 11.3, h: 0.46,
    fontSize: 14, color: P.cream, bold: true, valign: "middle",
  });

  s.addNotes("案例总结：这场谈判不是一次成功的商务磋商，而是一场因信息判断失误、需求信号过早暴露、谈判手段与商业目标脱节而导致的失利。洪总一方通过节奏控制和信息优势掌握主动；明玉一方虽然展现了耐心与诚意，却没有守住己方的替代方案和谈判地位，最终使公司在后续合作中被迫让利。");
}

// ---------- Build ----------
await pptx.writeFile({ fileName: OUT });
console.log("written:", OUT);
