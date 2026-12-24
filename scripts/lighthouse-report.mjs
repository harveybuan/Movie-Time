// Mobile Lighthouse medians for the main pages: `node scripts/lighthouse-report.mjs [baseUrl]`.
// Writes lighthouse-report.md, including the opportunities worth fixing. Reports only; it never fails on a score.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const LIGHTHOUSE = 'lighthouse@13.9.1';
const RUNS = 3;
const PATHS = ['/', '/anime', '/manga'];
const METRICS = {
  LCP: 'largest-contentful-paint', FCP: 'first-contentful-paint', TBT: 'total-blocking-time',
  CLS: 'cumulative-layout-shift', 'Server response': 'server-response-time', 'Page weight': 'total-byte-weight',
};

const baseUrl = process.argv[2] || process.env.PRODUCTION_URL || 'https://papiflix.vercel.app';
const outputDirectory = mkdtempSync(join(tmpdir(), 'lighthouse-'));

async function audit(path, index) {
  const output = join(outputDirectory, `${path.replace(/\W/g, '') || 'home'}-${index}.json`);
  await run('npx', ['--yes', LIGHTHOUSE, new URL(path, baseUrl).href, '--quiet', '--output=json', `--output-path=${output}`,
    '--only-categories=performance', '--chrome-flags=--headless=new --no-sandbox'], { timeout: 180_000 });
  const report = JSON.parse(readFileSync(output, 'utf8'));
  if (report.runtimeError) throw new Error(report.runtimeError.message);
  return report;
}

const lines = [`# Lighthouse (mobile, ${RUNS}-run median by score)`, '', `Site: ${baseUrl}`, '',
  `| Page | Score | ${Object.keys(METRICS).join(' | ')} |`, `| --- | ---: | ${Object.keys(METRICS).map(() => '---:').join(' | ')} |`];
const details = [];
for (const path of PATHS) {
  // One at a time: parallel audits compete for CPU and distort each other's timings.
  const reports = [];
  const errors = [];
  for (let i = 0; i < RUNS; i += 1) {
    try { reports.push(await audit(path, i)); } catch (error) { errors.push(error.message.split('\n')[0]); }
  }
  if (!reports.length) {
    lines.push(`| ${path} | failed | ${Object.keys(METRICS).map(() => '–').join(' | ')} |`);
    details.push('', `## ${path}`, '', `Every run failed: ${errors[0]}`);
    process.exitCode = 1;
    continue;
  }
  reports.sort((a, b) => a.categories.performance.score - b.categories.performance.score);
  const report = reports[Math.floor(reports.length / 2)];
  lines.push(`| ${path} | ${Math.round(report.categories.performance.score * 100)} | ${Object.values(METRICS).map((id) => report.audits[id]?.displayValue || '–').join(' | ')} |`);
  const opportunities = Object.values(report.audits)
    .filter((item) => item.score !== null && item.score < 0.9 && item.details && (item.metricSavings || item.details.overallSavingsMs))
    .map((item) => `- **${item.title}** (\`${item.id}\`) ${item.displayValue ?? ''}`.trimEnd());
  details.push('', `## ${path}`, '', ...(opportunities.length ? opportunities : ['No opportunities reported.']));
}
const report = [...lines, ...details, ''].join('\n');
writeFileSync('lighthouse-report.md', report);
console.log(report);
