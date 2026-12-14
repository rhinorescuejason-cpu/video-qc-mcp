import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { callTool } from '../src/mcp-server.mjs';

test('all 5 MCP tools work end-to-end on synthetic 1080x1920 vertical video with quiet audio, dead air & black intro', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-qc-mcp-e2e-'));
  const rawMp4 = path.join(tmpDir, 'raw_short.mp4');
  const masteredMp4 = path.join(tmpDir, 'mastered_short.mp4');
  const proofPng = path.join(tmpDir, 'proof_reels.png');

  try {
    // Build a 6s 1080x1920 clip:
    // - 0.0s..0.6s black intro + silence
    // - 0.6s..2.2s visible test pattern + quiet (-24dB) tone
    // - 2.2s..3.4s deliberate 1.2s silent gap
    // - 3.4s..6.0s visible test pattern + quiet (-24dB) tone
    execFileSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-y',
        '-f', 'lavfi', '-i', 'color=c=black:s=1080x1920:r=30:d=0.6',
        '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=5.4',
        '-f', 'lavfi', '-t', '0.6', '-i', 'anullsrc=r=48000:cl=mono',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.6',
        '-f', 'lavfi', '-t', '1.2', '-i', 'anullsrc=r=48000:cl=mono',
        '-f', 'lavfi', '-i', 'sine=frequency=523:sample_rate=48000:duration=2.6',
        '-filter_complex',
        '[0:v][1:v]concat=n=2:v=1:a=0[vout];[3:a]volume=-6dB[a1];[5:a]volume=-6dB[a2];[2:a][a1][4:a][a2]concat=n=4:v=0:a=1[aout]',
        '-map', '[vout]',
        '-map', '[aout]',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        rawMp4,
      ],
      { stdio: 'ignore' }
    );

    // 1. inspect_video
    const inspected = callTool('inspect_video', { filePath: rawMp4 });
    assert.equal(inspected.pass, true);
    assert.equal(inspected.video.width, 1080);
    assert.equal(inspected.video.height, 1920);
    assert.equal(inspected.video.isVertical916, true);
    assert.equal(inspected.video.pixFmt, 'yuv420p');

    // 2. check_loudness (should fail because audio is ~-26 LUFS, far quieter than -14 LUFS)
    const beforeLoud = callTool('check_loudness', { filePath: rawMp4 });
    assert.equal(beforeLoud.pass, false);
    assert.ok(beforeLoud.measured.integratedLufs < -20);

    // 3. master_loudness (two-pass linear loudnorm -> brings right to -14 LUFS target)
    const mastered = callTool('master_loudness', { inputPath: rawMp4, outputPath: masteredMp4 });
    assert.equal(fs.existsSync(masteredMp4), true);
    assert.equal(mastered.pass, true);
    assert.ok(Math.abs(mastered.after.integratedLufs - -14) <= 1.5);
    assert.ok(mastered.after.truePeakDbtp <= -0.9);

    // Verify no-clobber guard refuses overwrite
    assert.throws(
      () => callTool('master_loudness', { inputPath: rawMp4, outputPath: masteredMp4 }),
      /Refusing to overwrite/
    );

    // 4. detect_dead_air (should catch both silent gaps and the 0.6s black intro)
    const deadAir = callTool('detect_dead_air', { filePath: rawMp4, noiseDb: -35, minSilenceSec: 0.35, minBlackSec: 0.25 });
    assert.equal(deadAir.clean, false);
    assert.ok(deadAir.silences.length >= 2);
    assert.ok(deadAir.blackFrames.length >= 1);

    // 5. render_safezone_proof (Reels + 4:5 profile grid crop)
    const proof = callTool('render_safezone_proof', {
      inputPath: rawMp4,
      outputPath: proofPng,
      platform: 'reels',
      atSec: 1.5,
      showGrid45: true,
    });
    assert.equal(fs.existsSync(proofPng), true);
    assert.equal(proof.canvas.width, 1080);
    assert.equal(proof.canvas.height, 1920);
    assert.equal(proof.grid45CropPx.height, 1350);

    const proofInspect = callTool('inspect_video', { filePath: proofPng });
    assert.equal(proofInspect.video.width, 1080);
    assert.equal(proofInspect.video.height, 1920);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
