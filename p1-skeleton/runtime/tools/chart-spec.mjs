/**
 * chart-spec contract — 核心中间件。
 *
 * 原则：**数值不进 spec**。spec 只声明「取哪一列、画成什么」，数值一律由 P1 从
 * CSV 现读。模型全程不碰数字 ⇒ 从物理上排除「模型编数而回执 sha256 照样通过」
 * 这一类假绿（同族病见 Pioneer 评议 §10.2 对 audit_claims 的实测）。
 *
 * 契约页：docs/W2-chart-spec.md
 */
export const SPEC_VERSION = "1.0";
export const KINDS = new Set(["line", "bar", "scatter"]);
export const SCALES = new Set(["linear", "log"]);

/** 任何位置出现这些键 = 模型开始抄数，直接拒。 */
const FORBIDDEN_KEYS = new Set([
  "data", "values", "points", "measurements", "series_data", "datapoints", "y_values", "x_values",
]);
/** 单个数组超过这个长度就当作「抄了一串数据」而不是「列名列表」。 */
const MAX_LEGIT_ARRAY = 8;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function walk(node, path, errs) {
  if (Array.isArray(node)) {
    if (node.length > MAX_LEGIT_ARRAY && node.every((v) => typeof v === "number"))
      errs.push(`${path}: numeric array of length ${node.length} — 数值不得进 spec（从 CSV 现读）`);
    node.forEach((v, i) => walk(v, `${path}[${i}]`, errs));
    return;
  }
  if (!isObj(node)) return;
  for (const [k, v] of Object.entries(node)) {
    if (FORBIDDEN_KEYS.has(k)) errs.push(`${path}.${k}: forbidden key — 数值不得进 spec`);
    walk(v, `${path}.${k}`, errs);
  }
}

/**
 * @param {any} spec    模型产出的 chart-spec
 * @param {{header: string[], rows: string[][], inputSha: string}} ctx  CSV 实况
 * @returns {string[]} 错误列表，空数组 = 通过
 */
export function validateChartSpec(spec, ctx) {
  const errs = [];
  if (!isObj(spec)) return ["spec: 必须是 JSON 对象"];

  walk(spec, "spec", errs);

  if (spec.spec_version !== SPEC_VERSION) errs.push(`spec_version: 必须是 "${SPEC_VERSION}"，got ${JSON.stringify(spec.spec_version)}`);
  if (!KINDS.has(spec.kind)) errs.push(`kind: 必须是 ${[...KINDS].join("|")}，got ${JSON.stringify(spec.kind)}`);
  if (typeof spec.title !== "string" || spec.title.trim() === "") errs.push("title: 必须是非空字符串");

  const header = ctx.header ?? [];
  const colIndex = (name) => header.indexOf(name);

  for (const [ax, need] of [["x", true], ["y", true]]) {
    const a = spec[ax];
    if (!isObj(a)) { errs.push(`${ax}: 缺失或不是对象`); continue; }
    if (typeof a.column !== "string") errs.push(`${ax}.column: 缺失`);
    else if (colIndex(a.column) < 0) errs.push(`${ax}.column: CSV 无此列 ${JSON.stringify(a.column)}（有 ${header.join("|")}）`);
    if (typeof a.label !== "string" || a.label.trim() === "") errs.push(`${ax}.label: 必须是非空字符串`);
    if (!SCALES.has(a.scale)) errs.push(`${ax}.scale: 必须是 ${[...SCALES].join("|")}，got ${JSON.stringify(a.scale)}`);
  }

  const s = spec.series;
  if (!isObj(s)) errs.push("series: 缺失或不是对象");
  else {
    if (typeof s.column !== "string") errs.push("series.column: 缺失");
    else if (colIndex(s.column) < 0) errs.push(`series.column: CSV 无此列 ${JSON.stringify(s.column)}`);
    if (!Array.isArray(s.include) || s.include.length === 0) errs.push("series.include: 必须是非空数组");
    else if (colIndex(s.column) >= 0) {
      const known = new Set(ctx.rows.map((r) => r[colIndex(s.column)]));
      for (const v of s.include)
        if (!known.has(v)) errs.push(`series.include: ${JSON.stringify(v)} 不在 CSV 的 ${s.column} 取值里（有 ${[...known].join("|")}）`);
    }
    if (s.labels !== undefined) {
      if (!isObj(s.labels)) errs.push("series.labels: 必须是对象");
      else for (const v of s.include ?? [])
        if (typeof s.labels[v] !== "string" || s.labels[v].trim() === "")
          errs.push(`series.labels.${v}: 缺失非空字符串`);
    }
  }

  const st = spec.style;
  if (st !== undefined) {
    if (!isObj(st)) errs.push("style: 必须是对象");
    else {
      for (const k of ["width_in", "height_in"]) {
        const v = st[k];
        if (v !== undefined && !(typeof v === "number" && v >= 2 && v <= 20))
          errs.push(`style.${k}: 必须是 2–20 的数值，got ${JSON.stringify(v)}`);
      }
      if (st.dpi !== undefined && !(Number.isInteger(st.dpi) && st.dpi >= 50 && st.dpi <= 600))
        errs.push(`style.dpi: 必须是 50–600 的整数，got ${JSON.stringify(st.dpi)}`);
      if (st.grid !== undefined && typeof st.grid !== "boolean") errs.push("style.grid: 必须是布尔值");
    }
  }

  if (!isObj(spec.source)) errs.push("source: 缺失或不是对象");
  else {
    if (typeof spec.source.input !== "string") errs.push("source.input: 缺失");
    if (spec.source.input_sha256 !== ctx.inputSha)
      errs.push(`source.input_sha256: 与输入实况不符（spec=${JSON.stringify(spec.source.input_sha256)} real=${ctx.inputSha}）`);
  }

  return errs;
}
