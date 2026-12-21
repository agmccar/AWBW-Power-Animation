// Drive headless Firefox over WebDriver BiDi: open the mock page, run checks, take timed screenshots.
// Usage: node tools/bidi_shot.mjs <outdir> <jobs.json>
//   jobs.json: [{ "name": "andy_s", "query": "co=Andy&kind=S", "times": [300, 900], "eval": "js expr (optional)" }]
// Needs: firefox on PATH. Uses a throwaway profile in <outdir>/ffprof.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const [outDir, jobsFile] = process.argv.slice(2);
const jobs = JSON.parse(readFileSync(jobsFile, "utf8"));
const page = "file://" + resolve(dirname(fileURLToPath(import.meta.url)), "test_page.html");
mkdirSync(outDir + "/ffprof", { recursive: true });

const port = 9000 + Math.floor(Math.random() * 500);
const ff = spawn("firefox", ["--headless", "-no-remote", "-profile", outDir + "/ffprof", "--remote-debugging-port", String(port), "--window-size=900,640"], { stdio: ["ignore", "ignore", "pipe"] });
let ready;
const up = new Promise((r) => (ready = r));
ff.stderr.on("data", (d) => { if (String(d).includes("WebDriver BiDi listening")) ready(); });
await Promise.race([up, new Promise((r) => setTimeout(r, 15000))]);

const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await cmd("session.new", { capabilities: {} });
const tree = await cmd("browsingContext.getTree", {});
const ctx = tree.result.contexts[0].context;
const ev = async (expr) => {
  const r = await cmd("script.evaluate", { expression: expr, target: { context: ctx }, awaitPromise: true, resultOwnership: "none" });
  if (r.type === "error" || r.result?.type === "exception") return { error: r.message || JSON.stringify(r.result.exceptionDetails?.text) };
  return r.result.result;
};

for (const job of jobs) {
  await cmd("browsingContext.navigate", { context: ctx, url: `${page}?${job.query}`, wait: "complete" });
  for (let i = 0; i < 100; i++) { const t = await ev("document.title"); if (String(t.value).startsWith("READY")) break; await sleep(50); }
  if (job.pre) await ev(job.pre);
  if (job.setFiles) {
    const r = await cmd("script.evaluate", { expression: `document.querySelector(${JSON.stringify(job.setFiles.selector)})`, target: { context: ctx }, awaitPromise: false, resultOwnership: "root" });
    const el = r.result.result;
    const sr = await cmd("input.setFiles", { context: ctx, element: { sharedId: el.sharedId }, files: job.setFiles.files });
    if (sr.type === "error") console.log("setFiles error", sr.message);
    await sleep(job.setFiles.waitMs || 800);
  }
  if (job.eval) {
    const r = await ev(job.eval);
    console.log(job.name, "eval:", r.value ?? JSON.stringify(r));
  }
  for (const t of job.times || []) {
    await ev(`document.getAnimations().forEach(a => { a.pause(); a.currentTime = ${t}; }), 1`);
    await sleep(80);
    const s = await cmd("browsingContext.captureScreenshot", { context: ctx, clip: job.clip || { type: "box", x: 10, y: 10, width: 720, height: 480 } });
    const f = `${outDir}/${job.name}_${String(t).padStart(5, "0")}.png`;
    writeFileSync(f, Buffer.from(s.result.data, "base64"));
  }
}
await cmd("session.end", {});
ws.close();
ff.kill();
