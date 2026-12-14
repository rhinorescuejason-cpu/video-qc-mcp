import {
  checkLoudness,
  detectDeadAir,
  inspectVideo,
  masterLoudness,
  renderSafeZoneProof,
} from './qc-engine.mjs';

const HELP = `video-qc-mcp v0.1.0 — Local FFmpeg Video QC & 9:16 Safe-Zone Proof MCP Server + CLI

MCP SERVER MODE (stdio JSON-RPC 2.0)
  video-qc-mcp                   # starts stdio MCP server
  video-qc-mcp --mcp             # starts stdio MCP server explicitly

STANDALONE CLI MODE
  video-qc-mcp inspect  <file> [--json]
  video-qc-mcp loudness <file> [--target -14] [--tp -1.0] [--json]
  video-qc-mcp master   <input> [--out <output>] [--target -14] [--tp -1.0] [--json]
  video-qc-mcp dead-air <file> [--noise-db -35] [--min-silence 0.35] [--min-black 0.25] [--json]
  video-qc-mcp proof    <input> [--out <proof.png>] [--platform strict|tiktok|shorts|reels] [--at 1.5] [--grid-45] [--json]

WEB TOOLS & DOCS
  Interactive Browser Safe-Zone Checker + 1080x1920 PNG Export:
  https://shortscutai.com/calculators/shorts-safe-zone-checker
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

export async function runCli(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return;
  }

  const { positionals, flags } = parseArgs(argv);
  const [cmd, target] = positionals;
  const asJson = Boolean(flags.json);

  if (cmd === 'inspect') {
    if (!target) throw new Error('Usage: video-qc-mcp inspect <file> [--json]');
    const res = inspectVideo(target);
    if (asJson) return console.log(JSON.stringify(res, null, 2));
    console.log(`File:   ${res.filePath}`);
    console.log(
      `Video:  ${res.video ? `${res.video.width}x${res.video.height} ${res.video.codec} (${res.video.pixFmt}) @ ${res.video.frameRate}` : 'none'}`
    );
    console.log(
      `Audio:  ${res.audio ? `${res.audio.codec} ${res.audio.sampleRate}Hz ${res.audio.channels}ch` : 'none'}`
    );
    console.log(`Status: ${res.pass ? 'PASS' : 'NEEDS FIX (' + res.issues.join(' | ') + ')'}`);
    return;
  }

  if (cmd === 'loudness') {
    if (!target) throw new Error('Usage: video-qc-mcp loudness <file> [--target -14] [--tp -1.0] [--json]');
    const res = checkLoudness(
      target,
      flags.target !== undefined ? Number(flags.target) : -14.0,
      flags.tp !== undefined ? Number(flags.tp) : -1.0
    );
    if (asJson) return console.log(JSON.stringify(res, null, 2));
    console.log(
      `Measured: ${res.measured.integratedLufs.toFixed(2)} LUFS · True Peak ${res.measured.truePeakDbtp.toFixed(2)} dBTP · LRA ${res.measured.loudnessRangeLu.toFixed(1)} LU`
    );
    console.log(`Status:   ${res.pass ? 'PASS' : 'NEEDS MASTERING (' + res.issues.join(' | ') + ')'}`);
    return;
  }

  if (cmd === 'master') {
    if (!target) throw new Error('Usage: video-qc-mcp master <input> [--out <output>] [--json]');
    const res = masterLoudness(target, flags.out, {
      targetLufs: flags.target !== undefined ? Number(flags.target) : -14.0,
      maxTruePeakDbtp: flags.tp !== undefined ? Number(flags.tp) : -1.0,
    });
    if (asJson) return console.log(JSON.stringify(res, null, 2));
    console.log(`Output: ${res.outputPath}`);
    console.log(
      `Before: ${res.before.integratedLufs.toFixed(2)} LUFS (${res.before.truePeakDbtp.toFixed(2)} dBTP)`
    );
    console.log(
      `After:  ${res.after.integratedLufs.toFixed(2)} LUFS (${res.after.truePeakDbtp.toFixed(2)} dBTP) -> ${res.pass ? 'PASS' : 'CHECK'}`
    );
    return;
  }

  if (cmd === 'dead-air') {
    if (!target) throw new Error('Usage: video-qc-mcp dead-air <file> [--json]');
    const res = detectDeadAir(target, {
      noiseDb: flags['noise-db'] !== undefined ? Number(flags['noise-db']) : -35,
      minSilenceSec: flags['min-silence'] !== undefined ? Number(flags['min-silence']) : 0.35,
      minBlackSec: flags['min-black'] !== undefined ? Number(flags['min-black']) : 0.25,
    });
    if (asJson) return console.log(JSON.stringify(res, null, 2));
    console.log(`Silences found:     ${res.silences.length} (total ${res.totalSilenceSec}s)`);
    console.log(`Black frames found: ${res.blackFrames.length}`);
    for (const s of res.silences) {
      console.log(`  - silence ${s.startSec}s -> ${s.endSec}s (${s.durationSec}s)`);
    }
    for (const b of res.blackFrames) {
      console.log(`  - black   ${b.startSec}s -> ${b.endSec}s (${b.durationSec}s)`);
    }
    return;
  }

  if (cmd === 'proof') {
    if (!target) throw new Error('Usage: video-qc-mcp proof <input> [--out <proof.png>] [--platform strict|tiktok|shorts|reels] [--json]');
    const res = renderSafeZoneProof(target, flags.out, {
      platform: flags.platform || 'strict',
      atSec: flags.at !== undefined ? Number(flags.at) : undefined,
      showGrid45: flags['grid-45'] !== undefined ? Boolean(flags['grid-45']) : undefined,
    });
    if (asJson) return console.log(JSON.stringify(res, null, 2));
    console.log(`Proof PNG: ${res.outputPath}`);
    console.log(`Profile:   ${res.platformLabel}`);
    console.log(
      `Safe Box:  x=${res.safeBoxPx.x} y=${res.safeBoxPx.y} w=${res.safeBoxPx.width} h=${res.safeBoxPx.height} (captions y=${res.captionSweetSpotPx.y}..${res.captionSweetSpotPx.y + res.captionSweetSpotPx.height})`
    );
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run \`video-qc-mcp --help\` for usage.`);
}
