// Helper for the daily lesson routine. Reads the passcode from DC_PASSCODE or .passcode; never prints it.
//   node tools/lessons.mjs status            what has been taught, and which upcoming dates still need a lesson
//   node tools/lessons.mjs show <date> ...   print decrypted lessons
//   node tools/lessons.mjs add <file> ...    check lesson files, then encrypt and list them
import { readFileSync, existsSync } from "node:fs";
import { pbkdf2Sync, createDecipheriv } from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const AHEAD = 4; // today plus the next 4 days
const passFile = join(root, ".passcode");
const pass = process.env.DC_PASSCODE || (existsSync(passFile) ? readFileSync(passFile, "utf8").trim() : "");
if (!pass) { console.error("No passcode: set DC_PASSCODE or create .passcode"); process.exit(1); }
const idx = JSON.parse(readFileSync(join(root, "lessons", "index.json"), "utf8"));
const key = pbkdf2Sync(pass, Buffer.from(idx.salt, "base64"), idx.iter, 32, "sha256");
function read(date) {
  const { iv, ct } = JSON.parse(readFileSync(join(root, "lessons", date + ".json"), "utf8"));
  const b = Buffer.from(ct, "base64"), d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAuthTag(b.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(b.subarray(0, -16)), d.final()]).toString("utf8"));
}
const dates = [...idx.dates].sort();
const weekday = d => new Date(d + "T00:00:00Z").getUTCDay();
const isRevision = d => [0, 3].includes(weekday(d));

function check(L, taught) {
  const bad = [], need = (ok, msg) => { if (!ok) bad.push(msg); };
  const str = x => typeof x === "string" && x.trim() !== "";
  const line = (x, at) => need(x && str(x.zh) && str(x.py) && str(x.en), at + ": needs zh, py and en");
  const struct = (s, at, min) => {
    if (!s) return bad.push(at + ": missing");
    for (const k of ["pattern", "pinyin", "meaning", "explain"]) need(str(s[k]), at + "." + k + ": missing");
    const ex = s.examples || [];
    need(ex.length >= min, at + ": too few examples"); ex.forEach((e, i) => line(e, at + ".examples[" + i + "]"));
    need(ex.filter(e => e.forHer).length === 1, at + ": exactly one example needs forHer");
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(L.date || "")) return ["date: must be YYYY-MM-DD"];
  const rev = isRevision(L.date);
  need(L.dayType === (rev ? "revision" : "new"), "dayType: wrong for this weekday");
  need(!dates.includes(L.date), "date: a lesson already exists for " + L.date);
  for (const k of ["theme", "title", "intro"]) need(str(L[k]), k + ": missing");
  const words = L.words || [];
  need(rev ? words.length >= 8 && words.length <= 10 : words.length === 5, "words: wrong number");
  words.forEach((w, i) => {
    for (const k of ["hanzi", "pinyin", "english"]) need(str(w[k]), "words[" + i + "]." + k + ": missing");
    line(w.example, "words[" + i + "].example");
    if (!rev) need(!taught.words.has(w.hanzi), "words: " + w.hanzi + " was already taught");
  });
  const lines = L.dialogue?.lines || [];
  need(str(L.dialogue?.setting), "dialogue.setting: missing");
  need(lines.length >= 6 && lines.length <= 8, "dialogue: needs 6-8 lines");
  lines.forEach((l, i) => { line(l, "dialogue.lines[" + i + "]"); need(l.who === "you" || (l.who === "other" && str(l.name)), "dialogue.lines[" + i + "]: who/name"); });
  if (rev) {
    need((L.structures || []).length > 0, "structures: missing");
    (L.structures || []).forEach((s, i) => struct(s, "structures[" + i + "]", 2));
    need((L.yourTurn || []).length === (weekday(L.date) === 0 ? 3 : 2), "yourTurn: wrong number");
    (L.yourTurn || []).forEach((t, i) => { need(str(t.who) && str(t.hint), "yourTurn[" + i + "]: who/hint"); line(t.prompt, "yourTurn[" + i + "].prompt"); line(t.model, "yourTurn[" + i + "].model"); });
  } else {
    struct(L.structure, "structure", 3);
    need(!taught.patterns.has(L.structure?.pattern), "structure: pattern was already taught");
    const said = lines.map(l => l.zh).join("");
    words.forEach(w => need(said.includes(w.hanzi), "dialogue: does not use " + w.hanzi));
  }
  const quiz = L.quiz || [];
  need(rev ? quiz.length >= 6 && quiz.length <= 8 : quiz.length === 4, "quiz: wrong number of questions");
  quiz.forEach((q, i) => {
    const at = "quiz[" + i + "]", o = q.options || [];
    need(str(q.q) && str(q.explain), at + ": q/explain missing");
    need(o.length >= 3 && o.length <= 4, at + ": needs 3-4 options");
    need(Number.isInteger(q.answer) && q.answer >= 0 && q.answer < o.length, at + ": bad answer index");
    o.forEach((x, j) => need(typeof x === "string" ? str(x) && !/\p{Script=Han}/u.test(x) : str(x?.zh) && str(x?.py), at + ".options[" + j + "]: Chinese needs zh and py"));
  });
  line(L.useToday, "useToday"); need(str(L.useToday?.tip), "useToday.tip: missing");
  // Reading rule: Chinese inside English text must be followed by "(pinyin, English)".
  (function walk(v, path) {
    if (typeof v === "string") {
      const k = path.split(".").pop();
      if (/^(note|explain|tip|hint|setting|q|intro|title|theme|meaning|english|en)$/.test(k) && /\p{Script=Han}/u.test(v) && !/\([^)]*[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/iu.test(v)) bad.push(path + ": Chinese without (pinyin, English)");
    } else if (v && typeof v === "object") for (const k of Object.keys(v)) walk(v[k], path ? path + "." + k : k);
  })(L, "");
  return bad;
}
function taughtSoFar() {
  const t = { words: new Set(), patterns: new Set() };
  for (const d of dates) { const L = read(d); (L.words || []).forEach(w => t.words.add(w.hanzi)); if (L.structure) t.patterns.add(L.structure.pattern); }
  return t;
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "status") {
  for (const d of dates) { const L = read(d); console.log([d, L.dayType, L.title, L.structure?.pattern || "-", (L.words || []).map(w => w.hanzi).join(" ")].join(" | ")); }
  const base = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" }) + "T00:00:00Z");
  const want = Array.from({ length: AHEAD + 1 }, (_, i) => new Date(+base + i * 864e5).toISOString().slice(0, 10));
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const missing = want.filter(d => !dates.includes(d));
  console.log("\nToday (Shanghai): " + want[0]);
  console.log("NEEDED: " + (missing.map(d => d + " " + names[weekday(d)] + (isRevision(d) ? " revision" : " new")).join(", ") || "none"));
} else if (cmd === "show") {
  for (const d of args) console.log(JSON.stringify(read(d), null, 1));
} else if (cmd === "add") {
  const taught = taughtSoFar(); let failed = !args.length;
  for (const f of args) {
    const L = JSON.parse(readFileSync(f, "utf8")), bad = check(L, taught);
    if (bad.length) { failed = true; console.error(f + "\n  - " + bad.join("\n  - ")); }
    if (L.dayType === "new") { (L.words || []).forEach(w => taught.words.add(w.hanzi)); taught.patterns.add(L.structure?.pattern); }
  }
  if (failed) { console.error("Nothing added."); process.exit(1); }
  process.exit(spawnSync(process.execPath, [join(root, "tools", "add-lesson.mjs"), ...args], { stdio: "inherit", env: { ...process.env, DC_PASSCODE: pass } }).status ?? 1);
} else { console.error("Use: status | show <date> | add <file>"); process.exit(1); }
