import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const SAFE_ZONE_PROFILES = {
  strict: {
    label: 'All-Platform Safe (Strict: Shorts + TikTok + Reels)',
    topPct: 0.14,
    bottomPct: 0.24,
    rightPct: 0.17,
    leftPct: 0.04,
    grid45: false,
  },
  tiktok: {
    label: 'TikTok 9:16 Safe Zone',
    topPct: 0.12,
    bottomPct: 0.24,
    rightPct: 0.17,
    leftPct: 0.04,
    grid45: false,
  },
  shorts: {
    label: 'YouTube Shorts 9:16 Safe Zone',
    topPct: 0.13,
    bottomPct: 0.22,
    rightPct: 0.16,
    leftPct: 0.04,
    grid45: false,
  },
  reels: {
    label: 'Instagram Reels + 4:5 Profile Grid Crop (1080x1350)',
    topPct: 0.14,
    bottomPct: 0.23,
    rightPct: 0.15,
    leftPct: 0.04,
    grid45: true,
  },
};

export function requireFfmpeg() {
  for (const bin of ['ffmpeg', 'ffprobe']) {
    const res = spawnSync(bin, ['-version'], { encoding: 'utf8' });
    if (res.error || res.status !== 0) {
      throw new Error(`Missing required CLI binary on PATH: ${bin}. Install FFmpeg first.`);
    }
  }
}

export function inspectVideo(filePath) {
  requireFfmpeg();
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) throw new Error(`File not found: ${absPath}`);

  const raw = execFileSync(
    'ffprobe',
    [
      '-v', 'error',
      '-show_entries', 'format=duration,size,bit_rate,format_name',
      '-show_entries', 'stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,duration,sample_rate,channels',
      '-of', 'json',
      absPath,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );

  const parsed = JSON.parse(raw);
  const streams = parsed.streams || [];
  const v = streams.find((s) => s.codec_type === 'video') || null;
  const a = streams.find((s) => s.codec_type === 'audio') || null;
  const durationSec = Number(parsed.format?.duration || 0);
  const sizeBytes = Number(parsed.format?.size || 0);

  const issues = [];
  let isVertical916 = false;
  let aspectRatio = null;

  if (!v) {
    issues.push('No video stream found.');
  } else {
    const w = Number(v.width || 0);
    const h = Number(v.height || 0);
    aspectRatio = h > 0 ? Number((w / h).toFixed(4)) : null;
    isVertical916 = h > 0 && Math.abs(w / h - 9 / 16) < 0.02;
    if (v.pix_fmt && v.pix_fmt !== 'yuv420p') {
      issues.push(`Pixel format is ${v.pix_fmt}; social platforms require yuv420p for reliable H.264 playback.`);
    }
    if (v.codec_name && !['h264', 'hevc', 'vp9', 'av1'].includes(v.codec_name)) {
      issues.push(`Video codec is ${v.codec_name}; H.264 (libx264) is recommended for universal social upload compatibility.`);
    }
  }

  let avDriftSec = null;
  if (v && a && v.duration && a.duration) {
    avDriftSec = Number(Math.abs(Number(v.duration) - Number(a.duration)).toFixed(3));
    if (avDriftSec > 0.25) {
      issues.push(`Audio/video stream duration mismatch of ${avDriftSec}s detected (check for trailing silence or sync drift).`);
    }
  } else if (!a) {
    issues.push('No audio stream found.');
  }

  return {
    filePath: absPath,
    format: parsed.format?.format_name || null,
    durationSec: Number(durationSec.toFixed(3)),
    sizeBytes,
    video: v
      ? {
          codec: v.codec_name,
          width: Number(v.width || 0),
          height: Number(v.height || 0),
          pixFmt: v.pix_fmt || null,
          frameRate: v.r_frame_rate || null,
          aspectRatio,
          isVertical916,
        }
      : null,
    audio: a
      ? {
          codec: a.codec_name,
          sampleRate: Number(a.sample_rate || 0),
          channels: Number(a.channels || 0),
        }
      : null,
    avDriftSec,
    issues,
    pass: issues.length === 0,
  };
}

export function checkLoudness(filePath, targetLufs = -14.0, maxTruePeakDbtp = -1.0) {
  requireFfmpeg();
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) throw new Error(`File not found: ${absPath}`);

  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-i', absPath,
      '-af', `loudnorm=I=${targetLufs}:TP=${maxTruePeakDbtp}:LRA=11:print_format=json`,
      '-f', 'null',
      '-',
    ],
    { encoding: 'utf8' }
  );
  if (res.error) throw res.error;
  const stderr = String(res.stderr || '');
  const match = stderr.match(/\{\s*"input_i"\s*:[\s\S]*?\}/);
  if (!match) {
    throw new Error(`Unable to parse FFmpeg loudnorm measurement for ${absPath}`);
  }
  const m = JSON.parse(match[0]);
  const integratedLufs = Number(m.input_i);
  const truePeakDbtp = Number(m.input_tp);
  const loudnessRangeLu = Number(m.input_lra);
  const threshold = Number(m.input_thresh);
  const targetOffset = Number(m.target_offset);

  const issues = [];
  if (Math.abs(integratedLufs - targetLufs) > 1.5) {
    issues.push(`Integrated loudness ${integratedLufs.toFixed(2)} LUFS is outside ${targetLufs} +/- 1.5 LU target.`);
  }
  if (truePeakDbtp > maxTruePeakDbtp + 0.1) {
    issues.push(`True peak ${truePeakDbtp.toFixed(2)} dBTP exceeds ${maxTruePeakDbtp.toFixed(1)} dBTP ceiling.`);
  }

  return {
    filePath: absPath,
    targetLufs,
    maxTruePeakDbtp,
    measured: {
      integratedLufs,
      truePeakDbtp,
      loudnessRangeLu,
      threshold,
      targetOffset,
    },
    issues,
    pass: issues.length === 0,
  };
}

export function masterLoudness(inputPath, outputPath, options = {}) {
  requireFfmpeg();
  const absIn = path.resolve(inputPath);
  if (!fs.existsSync(absIn)) throw new Error(`Input file not found: ${absIn}`);

  const targetLufs = Number(options.targetLufs ?? -14.0);
  const maxTruePeakDbtp = Number(options.maxTruePeakDbtp ?? -1.0);
  const absOut = path.resolve(
    outputPath ||
      path.join(
        path.dirname(absIn),
        `${path.basename(absIn, path.extname(absIn))}_14lufs${path.extname(absIn) || '.mp4'}`
      )
  );

  if (fs.existsSync(absOut)) {
    throw new Error(`Refusing to overwrite existing file: ${absOut} (-n no-clobber policy).`);
  }
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  // Pass 1: Measure exact integrated loudness & true peak
  const before = checkLoudness(absIn, targetLufs, maxTruePeakDbtp);
  const m = before.measured;

  // Pass 2: Apply exact linear two-pass loudnorm (copy video stream untouched when video exists)
  const info = inspectVideo(absIn);
  const filter =
    `loudnorm=I=${targetLufs}:TP=${maxTruePeakDbtp}:LRA=11:` +
    `measured_I=${m.integratedLufs}:measured_TP=${m.truePeakDbtp}:` +
    `measured_LRA=${m.loudnessRangeLu}:measured_thresh=${m.threshold}:` +
    `offset=${m.targetOffset}:linear=true`;

  const args = ['-hide_banner', '-n', '-i', absIn];
  if (info.video) {
    args.push('-c:v', 'copy');
  }
  args.push('-af', filter, '-ar', '48000');
  if (absOut.toLowerCase().endsWith('.wav')) {
    args.push('-c:a', 'pcm_s16le');
  } else {
    args.push('-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
  }
  args.push(absOut);

  execFileSync('ffmpeg', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  // Post-render verification pass
  const after = checkLoudness(absOut, targetLufs, maxTruePeakDbtp);
  return {
    inputPath: absIn,
    outputPath: absOut,
    targetLufs,
    maxTruePeakDbtp,
    before: before.measured,
    after: after.measured,
    pass: after.pass,
    issues: after.issues,
  };
}

export function detectDeadAir(filePath, options = {}) {
  requireFfmpeg();
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) throw new Error(`File not found: ${absPath}`);

  const noiseDb = Number(options.noiseDb ?? -35);
  const minSilenceSec = Number(options.minSilenceSec ?? 0.35);
  const minBlackSec = Number(options.minBlackSec ?? 0.25);

  const info = inspectVideo(absPath);

  // Silence detection
  const silRes = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-i', absPath,
      '-af', `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`,
      '-f', 'null',
      '-',
    ],
    { encoding: 'utf8' }
  );
  if (silRes.error) throw silRes.error;
  const silLog = String(silRes.stderr || '');

  const silences = [];
  let pendingStart = null;
  for (const line of silLog.split(/\r?\n/)) {
    const sm = line.match(/silence_start:\s*(-?[0-9.]+)/);
    if (sm) {
      pendingStart = Math.max(0, Number(sm[1]));
      continue;
    }
    const em = line.match(/silence_end:\s*(-?[0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
    if (em) {
      const end = Math.max(0, Number(em[1]));
      const duration = Number(em[2]);
      silences.push({
        startSec: Number((pendingStart ?? Math.max(0, end - duration)).toFixed(3)),
        endSec: Number(end.toFixed(3)),
        durationSec: Number(duration.toFixed(3)),
      });
      pendingStart = null;
    }
  }
  if (pendingStart !== null && info.durationSec > pendingStart) {
    silences.push({
      startSec: Number(pendingStart.toFixed(3)),
      endSec: Number(info.durationSec.toFixed(3)),
      durationSec: Number((info.durationSec - pendingStart).toFixed(3)),
    });
  }

  // Black-frame detection (when video exists)
  const blackFrames = [];
  if (info.video) {
    const blkRes = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-i', absPath,
        '-vf', `blackdetect=d=${minBlackSec}:pix_th=0.10`,
        '-an',
        '-f', 'null',
        '-',
      ],
      { encoding: 'utf8' }
    );
    if (blkRes.error) throw blkRes.error;
    for (const line of String(blkRes.stderr || '').split(/\r?\n/)) {
      const bm = line.match(/black_start:([0-9.]+)\s+black_end:([0-9.]+)\s+black_duration:([0-9.]+)/);
      if (bm) {
        blackFrames.push({
          startSec: Number(Number(bm[1]).toFixed(3)),
          endSec: Number(Number(bm[2]).toFixed(3)),
          durationSec: Number(Number(bm[3]).toFixed(3)),
        });
      }
    }
  }

  const totalSilenceSec = Number(silences.reduce((acc, s) => acc + s.durationSec, 0).toFixed(3));
  return {
    filePath: absPath,
    durationSec: info.durationSec,
    thresholds: { noiseDb, minSilenceSec, minBlackSec },
    silences,
    totalSilenceSec,
    blackFrames,
    clean: silences.length === 0 && blackFrames.length === 0,
  };
}

export function renderSafeZoneProof(inputPath, outputPath, options = {}) {
  requireFfmpeg();
  const absIn = path.resolve(inputPath);
  if (!fs.existsSync(absIn)) throw new Error(`Input file not found: ${absIn}`);

  const platformKey = String(options.platform || 'strict').toLowerCase();
  const profile = SAFE_ZONE_PROFILES[platformKey];
  if (!profile) {
    throw new Error(`Unknown platform "${platformKey}". Use one of: ${Object.keys(SAFE_ZONE_PROFILES).join(', ')}.`);
  }
  const showGrid45 = options.showGrid45 !== undefined ? Boolean(options.showGrid45) : profile.grid45;
  const info = inspectVideo(absIn);
  if (!info.video) throw new Error('Input file has no video/image stream to render safe-zone proof from.');

  const atSec =
    options.atSec !== undefined
      ? Number(options.atSec)
      : info.durationSec > 1
        ? Number((info.durationSec * 0.25).toFixed(2))
        : 0;

  const absOut = path.resolve(
    outputPath ||
      path.join(
        path.dirname(absIn),
        `${path.basename(absIn, path.extname(absIn))}_safezone_${platformKey}.png`
      )
  );
  if (fs.existsSync(absOut)) {
    throw new Error(`Refusing to overwrite existing proof image: ${absOut} (-n no-clobber policy).`);
  }
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const w = info.video.width;
  const h = info.video.height;
  const topPx = Math.round(h * profile.topPct);
  const bottomPx = Math.round(h * profile.bottomPct);
  const rightPx = Math.round(w * profile.rightPct);
  const leftPx = Math.round(w * profile.leftPct);

  const safeX = leftPx;
  const safeY = topPx;
  const safeW = Math.max(10, w - leftPx - rightPx);
  const safeH = Math.max(10, h - topPx - bottomPx);

  // Caption sweet spot (56% - 74% vertical height, clear of right action rail)
  const capY = Math.round(h * 0.56);
  const capH = Math.max(10, Math.round(h * 0.18));

  const boxes = [
    // Red semi-transparent UI danger zones
    `drawbox=x=0:y=0:w=${w}:h=${topPx}:color=red@0.35:t=fill`,
    `drawbox=x=0:y=${h - bottomPx}:w=${w}:h=${bottomPx}:color=red@0.35:t=fill`,
    `drawbox=x=${w - rightPx}:y=${topPx}:w=${rightPx}:h=${h - topPx - bottomPx}:color=red@0.35:t=fill`,
    // Green inner safe rectangle border (6px thick)
    `drawbox=x=${safeX}:y=${safeY}:w=${safeW}:h=${safeH}:color=0x22c55e@0.95:t=6`,
    // Cyan caption sweet-spot band border (4px thick)
    `drawbox=x=${safeX + 8}:y=${capY}:w=${Math.max(10, safeW - 16)}:h=${capH}:color=0x38bdf8@0.90:t=4`,
  ];

  let grid45Px = null;
  if (showGrid45) {
    // Center 4:5 profile grid crop box (e.g., 1080x1350 inside 1080x1920)
    const cropH = Math.min(h, Math.round((w * 5) / 4));
    const cropY = Math.round((h - cropH) / 2);
    boxes.push(`drawbox=x=2:y=${cropY}:w=${w - 4}:h=${cropH}:color=0xf59e0b@0.95:t=6`);
    grid45Px = { x: 0, y: cropY, width: w, height: cropH };
  }

  const args = ['-hide_banner', '-n'];
  if (atSec > 0) args.push('-ss', String(atSec));
  args.push('-i', absIn, '-frames:v', '1', '-vf', boxes.join(','), absOut);

  execFileSync('ffmpeg', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  return {
    inputPath: absIn,
    outputPath: absOut,
    platform: platformKey,
    platformLabel: profile.label,
    frameTimestampSec: atSec,
    canvas: { width: w, height: h },
    dangerZonesPx: { topPx, bottomPx, rightPx, leftPx },
    safeBoxPx: { x: safeX, y: safeY, width: safeW, height: safeH },
    captionSweetSpotPx: { x: safeX + 8, y: capY, width: Math.max(10, safeW - 16), height: capH },
    grid45CropPx: grid45Px,
    legend: {
      redFill: 'Platform UI danger zones (search bar, captions/title, right engagement rail)',
      greenBorder: 'Safe content rectangle',
      cyanBorder: 'Recommended animated caption sweet spot (56%-74% height)',
      amberBorder: showGrid45 ? 'Instagram 4:5 profile grid crop window' : null,
    },
  };
}
