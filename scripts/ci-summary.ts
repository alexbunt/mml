import { appendFileSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

function writeSummary(markdown: string) {
  const target = process.env.GITHUB_STEP_SUMMARY;
  if (target) {
    appendFileSync(target, `${markdown.trimEnd()}\n\n`);
  } else {
    process.stdout.write(`${markdown.trimEnd()}\n`);
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  return `${(kib / 1024).toFixed(2)} MiB`;
}

function pct(hit: number, total: number): string {
  return total === 0 ? '—' : `${((hit / total) * 100).toFixed(1)}%`;
}

function walkFiles(dir: string, root = dir): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkFiles(full, root));
    } else {
      out.push(relative(root, full));
    }
  }
  return out;
}

function summarizeBundle(clientDir = 'build/client', jsonOut = 'bundle-stats.json') {
  const files = walkFiles(clientDir)
    .map((file) => {
      const data = readFileSync(join(clientDir, file));
      return {
        file: file.replaceAll('\\', '/'),
        raw: data.byteLength,
        gzip: Bun.gzipSync(data).byteLength
      };
    })
    .sort((a, b) => b.gzip - a.gzip);

  const buckets = new Map<string, { files: number; raw: number; gzip: number }>();
  const categoryFor = (file: string) => {
    const ext = extname(file).toLowerCase();
    if (ext === '.js' || ext === '.mjs') return 'JS';
    if (ext === '.css') return 'CSS';
    if (ext === '.woff2' || ext === '.woff' || ext === '.ttf') return 'Fonts';
    return 'Other';
  };

  let totalRaw = 0;
  let totalGzip = 0;
  for (const item of files) {
    totalRaw += item.raw;
    totalGzip += item.gzip;
    const cat = categoryFor(item.file);
    const prev = buckets.get(cat) ?? { files: 0, raw: 0, gzip: 0 };
    buckets.set(cat, {
      files: prev.files + 1,
      raw: prev.raw + item.raw,
      gzip: prev.gzip + item.gzip
    });
  }

  writeFileSync(
    jsonOut,
    JSON.stringify(
      {
        total: { files: files.length, raw: totalRaw, gzip: totalGzip },
        categories: Object.fromEntries(buckets),
        files
      },
      null,
      2
    ) + '\n'
  );

  const rows = ['JS', 'CSS', 'Fonts', 'Other']
    .filter((cat) => buckets.has(cat))
    .map((cat) => {
      const b = buckets.get(cat)!;
      return `| ${cat} | ${b.files} | ${formatBytes(b.raw)} | ${formatBytes(b.gzip)} |`;
    });
  rows.push(
    `| **Total** | **${files.length}** | **${formatBytes(totalRaw)}** | **${formatBytes(totalGzip)}** |`
  );

  const topRows = files
    .slice(0, 15)
    .map((f) => `| \`${f.file}\` | ${formatBytes(f.raw)} | ${formatBytes(f.gzip)} |`);

  writeSummary(
    [
      '## SPA Bundle Size',
      '',
      '| Category | Files | Raw | Gzip |',
      '| --- | ---: | ---: | ---: |',
      ...rows,
      '',
      '<details><summary>Top 15 assets by gzipped size</summary>',
      '',
      '| Asset | Raw | Gzip |',
      '| --- | ---: | ---: |',
      ...topRows,
      '',
      '</details>'
    ].join('\n')
  );
}

type LcovFile = { file: string; lf: number; lh: number; fnf: number; fnh: number };

function summarizeLcov(lcovPath = 'coverage/lcov.info', title = 'Test Coverage') {
  const records: LcovFile[] = [];
  let current: (LcovFile & { daFound: number; daHit: number; hasLf: boolean }) | null = null;

  for (const line of readFileSync(lcovPath, 'utf8').split(/\r?\n/)) {
    if (line.startsWith('SF:')) {
      current = {
        file: line.slice(3),
        lf: 0,
        lh: 0,
        fnf: 0,
        fnh: 0,
        daFound: 0,
        daHit: 0,
        hasLf: false
      };
    } else if (!current) {
      continue;
    } else if (line.startsWith('LF:')) {
      current.lf = Number(line.slice(3));
      current.hasLf = true;
    } else if (line.startsWith('LH:')) {
      current.lh = Number(line.slice(3));
    } else if (line.startsWith('FNF:')) {
      current.fnf = Number(line.slice(4));
    } else if (line.startsWith('FNH:')) {
      current.fnh = Number(line.slice(4));
    } else if (line.startsWith('DA:')) {
      const hits = Number(line.slice(3).split(',')[1]);
      current.daFound += 1;
      if (hits > 0) current.daHit += 1;
    } else if (line === 'end_of_record') {
      records.push({
        file: current.file,
        lf: current.hasLf ? current.lf : current.daFound,
        lh: current.hasLf ? current.lh : current.daHit,
        fnf: current.fnf,
        fnh: current.fnh
      });
      current = null;
    }
  }

  const lf = records.reduce((s, r) => s + r.lf, 0);
  const lh = records.reduce((s, r) => s + r.lh, 0);
  const fnf = records.reduce((s, r) => s + r.fnf, 0);
  const fnh = records.reduce((s, r) => s + r.fnh, 0);

  const fileRows = [...records]
    .sort(
      (a, b) => (a.lf ? a.lh / a.lf : 1) - (b.lf ? b.lh / b.lf : 1) || a.file.localeCompare(b.file)
    )
    .map(
      (r) =>
        `| \`${r.file}\` | ${pct(r.lh, r.lf)} (${r.lh}/${r.lf}) | ${pct(r.fnh, r.fnf)} (${r.fnh}/${r.fnf}) |`
    );

  writeSummary(
    [
      `## ${title}`,
      '',
      '| Metric | Coverage | Covered / Total |',
      '| --- | ---: | ---: |',
      `| Lines | **${pct(lh, lf)}** | ${lh} / ${lf} |`,
      `| Functions | **${pct(fnh, fnf)}** | ${fnh} / ${fnf} |`,
      `| Files | ${records.length} | — |`,
      '',
      '<details><summary>Per-file coverage (lowest first)</summary>',
      '',
      '| File | Lines | Functions |',
      '| --- | ---: | ---: |',
      ...fileRows,
      '',
      '</details>'
    ].join('\n')
  );
}

type VitestJson = {
  numTotalTestSuites: number;
  numPassedTestSuites: number;
  numFailedTestSuites: number;
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests: number;
  startTime: number;
  testResults: Array<{
    name: string;
    status: string;
    startTime: number;
    endTime: number;
    assertionResults: Array<{ fullName: string; status: string }>;
  }>;
};

function summarizeVitest(jsonPath = 'vitest-results.json') {
  const report = JSON.parse(readFileSync(jsonPath, 'utf8')) as VitestJson;
  const totalFiles = report.testResults.length;
  const passedFiles = report.testResults.filter((r) => r.status === 'passed').length;
  const endTime = report.testResults.reduce((max, r) => Math.max(max, r.endTime), report.startTime);
  const durationSec = ((endTime - report.startTime) / 1000).toFixed(2);
  const failed = report.testResults.flatMap((suite) =>
    suite.assertionResults
      .filter((t) => t.status === 'failed')
      .map((t) => `- \`${relative(process.cwd(), suite.name)}\` — ${t.fullName}`)
  );

  const lines = [
    '## Vitest Summary',
    '',
    '| Files | Passed | Failed | Skipped | Total Tests | Duration |',
    '| ---: | ---: | ---: | ---: | ---: | ---: |',
    `| ${passedFiles} / ${totalFiles} | ${report.numPassedTests} | ${report.numFailedTests} | ${report.numPendingTests} | ${report.numTotalTests} | ${durationSec}s |`
  ];

  if (failed.length > 0) {
    lines.push('', '### Failed tests', '', ...failed);
  }

  writeSummary(lines.join('\n'));
}

const [command, ...args] = process.argv.slice(2);
switch (command) {
  case 'bundle':
    summarizeBundle(args[0], args[1]);
    break;
  case 'lcov':
    summarizeLcov(args[0], args[1]);
    break;
  case 'vitest':
    summarizeVitest(args[0]);
    break;
  default:
    console.error('Usage: bun scripts/ci-summary.ts <bundle|lcov|vitest> [args...]');
    process.exit(1);
}
