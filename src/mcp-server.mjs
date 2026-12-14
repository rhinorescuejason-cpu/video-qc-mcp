import readline from 'node:readline';
import {
  checkLoudness,
  detectDeadAir,
  inspectVideo,
  masterLoudness,
  renderSafeZoneProof,
} from './qc-engine.mjs';

export const SERVER_INFO = {
  name: 'video-qc-mcp',
  version: '0.1.0',
};

export const TOOLS = [
  {
    name: 'inspect_video',
    description:
      'Inspect a local video or audio file via ffprobe: returns resolution, aspect ratio, codec, yuv420p social compatibility, fps, audio sample rate, A/V duration drift, and pass/fail issues.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute or relative path to the local media file.' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'check_loudness',
    description:
      'Measure EBU R128 integrated loudness (LUFS), true peak (dBTP), and loudness range (LRA) via FFmpeg loudnorm against YouTube Shorts / TikTok / Reels targets (-14 LUFS, <= -1.0 dBTP).',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to the local video or audio file.' },
        targetLufs: { type: 'number', description: 'Target integrated loudness in LUFS (default: -14).' },
        maxTruePeakDbtp: { type: 'number', description: 'Ceiling true peak in dBTP (default: -1.0).' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'master_loudness',
    description:
      'Run non-destructive two-pass linear FFmpeg loudnorm mastering targeting -14 LUFS / -1.0 dBTP (copying video stream untouched) and verify the measured before/after LUFS.',
    inputSchema: {
      type: 'object',
      properties: {
        inputPath: { type: 'string', description: 'Path to the source video or audio file.' },
        outputPath: { type: 'string', description: 'Optional non-existing output path (default: <name>_14lufs.<ext>).' },
        targetLufs: { type: 'number', description: 'Target integrated loudness in LUFS (default: -14).' },
        maxTruePeakDbtp: { type: 'number', description: 'Ceiling true peak in dBTP (default: -1.0).' },
      },
      required: ['inputPath'],
    },
  },
  {
    name: 'detect_dead_air',
    description:
      'Detect awkward silent gaps (>0.35s) and black frames in a local video or audio file via FFmpeg silencedetect and blackdetect, returning exact start/end timestamps.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to the local video or audio file.' },
        noiseDb: { type: 'number', description: 'Silence threshold in dB (default: -35).' },
        minSilenceSec: { type: 'number', description: 'Minimum silence duration in seconds (default: 0.35).' },
        minBlackSec: { type: 'number', description: 'Minimum black-frame duration in seconds (default: 0.25).' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'render_safezone_proof',
    description:
      'Extract a frame from a local vertical video or image and burn semi-transparent red UI danger zones, green safe box, cyan caption sweet-spot band, and optional Instagram 4:5 profile grid lines into a PNG proof image.',
    inputSchema: {
      type: 'object',
      properties: {
        inputPath: { type: 'string', description: 'Path to the local vertical video or image.' },
        outputPath: { type: 'string', description: 'Optional non-existing PNG output path.' },
        platform: {
          type: 'string',
          enum: ['strict', 'tiktok', 'shorts', 'reels'],
          description: 'Target platform overlay profile (default: strict).',
        },
        atSec: { type: 'number', description: 'Timestamp in seconds to sample from video (default: 25% into clip).' },
        showGrid45: { type: 'boolean', description: 'Draw center 4:5 Instagram profile grid crop window (default: true for reels).' },
      },
      required: ['inputPath'],
    },
  },
];

export function callTool(name, args = {}) {
  switch (name) {
    case 'inspect_video':
      return inspectVideo(args.filePath);
    case 'check_loudness':
      return checkLoudness(args.filePath, args.targetLufs ?? -14.0, args.maxTruePeakDbtp ?? -1.0);
    case 'master_loudness':
      return masterLoudness(args.inputPath, args.outputPath, {
        targetLufs: args.targetLufs,
        maxTruePeakDbtp: args.maxTruePeakDbtp,
      });
    case 'detect_dead_air':
      return detectDeadAir(args.filePath, {
        noiseDb: args.noiseDb,
        minSilenceSec: args.minSilenceSec,
        minBlackSec: args.minBlackSec,
      });
    case 'render_safezone_proof':
      return renderSafeZoneProof(args.inputPath, args.outputPath, {
        platform: args.platform,
        atSec: args.atSec,
        showGrid45: args.showGrid45,
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export function handleJsonRpcMessage(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: msg?.id ?? null,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
    };
  }

  // Notifications have no id and expect no response
  const isNotification = msg.id === undefined || msg.id === null;
  if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
    return null;
  }

  if (msg.method === 'initialize') {
    const clientVersion = msg.params?.protocolVersion || '2024-11-05';
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: clientVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    };
  }

  if (msg.method === 'ping') {
    return { jsonrpc: '2.0', id: msg.id, result: {} };
  }

  if (msg.method === 'tools/list') {
    return { jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } };
  }

  if (msg.method === 'tools/call') {
    const toolName = msg.params?.name;
    const toolArgs = msg.params?.arguments || {};
    if (!toolName || !TOOLS.some((t) => t.name === toolName)) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32602, message: `Unknown tool "${toolName}"` },
      };
    }
    try {
      const output = callTool(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
          isError: false,
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: `Error: ${err.message}` }],
          isError: true,
        },
      };
    }
  }

  if (isNotification) return null;
  return {
    jsonrpc: '2.0',
    id: msg.id,
    error: { code: -32601, message: `Method not found: ${msg.method}` },
  };
}

export function startMcpServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'
      );
      return;
    }
    const response = handleJsonRpcMessage(parsed);
    if (response) {
      process.stdout.write(JSON.stringify(response) + '\n');
    }
  });
}
