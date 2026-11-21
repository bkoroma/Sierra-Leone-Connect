// Merges the V8 coverage files written by hook.mjs and lists, per file, every line that never ran.
// Usage: node tests/coverage/report.mjs <coverage-dir> [--lines]
import fs from 'fs';
const dir = process.argv[2], showLines = process.argv.includes('--lines');
const files = new Map(); // path -> { source, hit: Uint8Array (1 = executed, 0 = not, 255 = no code) }
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json') && !x.startsWith('sql-') && x !== 'summary.json')) {
  for (const e of JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'))) {
    const path = new URL(e.url).pathname.replace(/^\//, '');
    let rec = files.get(path);
    if (!rec) { rec = { source: e.source, hit: new Uint8Array(e.source.length) }; files.set(path, rec); }
    if (rec.source !== e.source) continue; // different version of the file; ignore
    // Innermost range wins: apply outer ranges first.
    const ranges = e.functions.flatMap(fn => fn.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    const run = new Uint8Array(e.source.length);
    for (const r of ranges) run.fill(r.count > 0 ? 1 : 0, r.startOffset, r.endOffset);
    for (let i = 0; i < run.length; i++) if (run[i]) rec.hit[i] = 1;
  }
}
let total = 0, missed = 0;
const report = [];
for (const [path, { source, hit }] of [...files].sort()) {
  const lines = source.split('\n'); let off = 0; const miss = [];
  lines.forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '').trim();
    if (code && !/^[})\];,]*$/.test(code)) {
      total++;
      // a line counts as executed when any of its non-blank characters ran
      let ran = false;
      for (let k = 0; k < line.length; k++) if (line[k] !== ' ' && hit[off + k]) { ran = true; break; }
      if (!ran) { missed++; miss.push(i + 1); }
    }
    off += line.length + 1;
  });
  const codeLines = lines.filter(l => { const c = l.replace(/\/\/.*$/, '').trim(); return c && !/^[})\];,]*$/.test(c); }).length;
  report.push({ path, codeLines, missed: miss.length, pct: (100 * (codeLines - miss.length) / codeLines).toFixed(1), miss });
}
for (const r of report) {
  console.log(`${r.path.padEnd(26)} ${String(r.codeLines).padStart(5)} lines  ${r.pct.padStart(5)}% run  ${r.missed} never ran`);
  if (showLines && r.missed) console.log('   ' + compress(r.miss));
}
console.log(`\nTOTAL ${total} lines, ${total - missed} ran (${(100 * (total - missed) / total).toFixed(1)}%), ${missed} never ran`);
fs.writeFileSync(`${dir}/summary.json`, JSON.stringify(report));
function compress(a) { const out = []; for (let i = 0; i < a.length; i++) { let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++; out.push(i === j ? `${a[i]}` : `${a[i]}-${a[j]}`); i = j; } return out.join(','); }
