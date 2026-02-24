import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import YTDlpWrapModule from 'yt-dlp-wrap';
import OpenAI from 'openai';

const YTDlpWrap = YTDlpWrapModule.default || YTDlpWrapModule;

const DEFAULT_OUTPUT_DIR = './xueqiu-data/youtube';
const DEFAULT_MODEL = 'whisper-1';

function printHelp() {
  console.log(`YouTube download + transcription

Usage:
  npm run youtube-transcribe -- --url="https://www.youtube.com/watch?v=..."

Options:
  --url=...             YouTube video URL (required)
  --download-mode=...   audio|video (default: audio)
  --out-dir=...         Output directory (default: ${DEFAULT_OUTPUT_DIR})
  --audio-format=...    Convert audio with ffmpeg (mp3/m4a/wav/flac)
  --model=...           OpenAI transcription model (default: ${DEFAULT_MODEL})
  --language=...        Language hint, e.g. zh/en
  --yt-dlp-bin=...      Custom yt-dlp binary path
  --proxy=...           Proxy passed to yt-dlp, e.g. socks5://127.0.0.1:7890
  --cookies=...         Cookies file path for age/login restricted videos
  --no-transcribe       Download media only (skip OpenAI transcription)
  --keep-audio          Keep downloaded media after transcription
  --help                Show this help

Environment:
  OPENAI_API_KEY        Required unless --no-transcribe is used
`);
}

function parseCliArgs(argv) {
  const args = {
    url: '',
    downloadMode: 'audio',
    outDir: DEFAULT_OUTPUT_DIR,
    audioFormat: '',
    model: DEFAULT_MODEL,
    language: '',
    ytDlpBin: '',
    proxy: '',
    cookies: '',
    noTranscribe: false,
    keepAudio: false,
    help: false
  };

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }
    if (arg.startsWith('--url=')) {
      args.url = arg.slice('--url='.length).trim();
      continue;
    }
    if (arg.startsWith('--u=')) {
      args.url = arg.slice('--u='.length).trim();
      continue;
    }
    if (arg.startsWith('--out-dir=')) {
      args.outDir = arg.slice('--out-dir='.length).trim() || DEFAULT_OUTPUT_DIR;
      continue;
    }
    if (arg.startsWith('--download-mode=')) {
      const mode = arg.slice('--download-mode='.length).trim().toLowerCase();
      if (mode === 'audio' || mode === 'video') {
        args.downloadMode = mode;
      }
      continue;
    }
    if (arg.startsWith('--audio-format=')) {
      args.audioFormat = arg.slice('--audio-format='.length).trim().toLowerCase();
      continue;
    }
    if (arg.startsWith('--model=')) {
      args.model = arg.slice('--model='.length).trim() || DEFAULT_MODEL;
      continue;
    }
    if (arg.startsWith('--language=')) {
      args.language = arg.slice('--language='.length).trim().toLowerCase();
      continue;
    }
    if (arg.startsWith('--yt-dlp-bin=')) {
      args.ytDlpBin = arg.slice('--yt-dlp-bin='.length).trim();
      continue;
    }
    if (arg.startsWith('--proxy=')) {
      args.proxy = arg.slice('--proxy='.length).trim();
      continue;
    }
    if (arg.startsWith('--cookies=')) {
      args.cookies = arg.slice('--cookies='.length).trim();
      continue;
    }
    if (arg === '--no-transcribe') {
      args.noTranscribe = true;
      continue;
    }
    if (arg === '--keep-audio') {
      args.keepAudio = true;
      continue;
    }
  }

  return args;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function sanitizeFilePart(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 80)
    .replace(/^_+|_+$/g, '') || 'youtube_video';
}

function getTimestampMinuteString() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${mi}`;
}

function isLikelyYoutubeUrl(value) {
  return /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be)\//i.test(String(value || ''));
}

function commandExists(command, versionArg = '--version') {
  try {
    const result = spawnSync(command, [versionArg], { stdio: 'ignore' });
    return result.status === 0;
  } catch {
    return false;
  }
}

function formatDuration(seconds) {
  const total = Number(seconds || 0);
  if (!Number.isFinite(total) || total <= 0) return 'unknown';
  const s = Math.floor(total % 60);
  const m = Math.floor((total / 60) % 60);
  const h = Math.floor(total / 3600);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

async function ensureYtDlpBinary(customPath) {
  if (customPath) {
    if (!fs.existsSync(customPath)) {
      throw new Error(`yt-dlp binary not found: ${customPath}`);
    }
    return customPath;
  }

  const localBinDir = path.resolve('./.bin');
  ensureDir(localBinDir);
  const localBinaryPath = path.join(localBinDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

  if (!fs.existsSync(localBinaryPath)) {
    console.log('yt-dlp not found, downloading latest binary from GitHub...');
    await YTDlpWrap.downloadFromGithub(localBinaryPath);
    if (process.platform !== 'win32') {
      fs.chmodSync(localBinaryPath, 0o755);
    }
  }

  return localBinaryPath;
}

function pickDownloadedFile(outDir, baseName, preferredExt) {
  const files = fs.readdirSync(outDir)
    .filter((name) => name.startsWith(`${baseName}.`))
    .map((name) => {
      const fullPath = path.join(outDir, name);
      const stat = fs.statSync(fullPath);
      return {
        name,
        fullPath,
        mtime: stat.mtimeMs,
        ext: path.extname(name).replace('.', '').toLowerCase()
      };
    })
    .sort((a, b) => b.mtime - a.mtime);

  if (files.length === 0) {
    return '';
  }

  if (preferredExt) {
    const matched = files.find((f) => f.ext === preferredExt);
    if (matched) return matched.fullPath;
  }

  const priority = ['m4a', 'mp3', 'wav', 'flac', 'mp4', 'webm', 'mkv', 'opus', 'ogg'];
  for (const ext of priority) {
    const matched = files.find((f) => f.ext === ext);
    if (matched) return matched.fullPath;
  }

  return files[0].fullPath;
}

function buildMarkdownReport({ metadata, transcriptText, sourceUrl, mediaPath, model, downloadMode }) {
  return [
    '# YouTube Transcription',
    '',
    `- Title: ${metadata.title || 'unknown'}`,
    `- Video ID: ${metadata.id || 'unknown'}`,
    `- Uploader: ${metadata.uploader || metadata.channel || 'unknown'}`,
    `- Duration: ${formatDuration(metadata.duration)}`,
    `- URL: ${sourceUrl}`,
    `- Download mode: ${downloadMode}`,
    `- Media file: ${mediaPath}`,
    `- Model: ${model || 'none'}`,
    '',
    '## Transcript',
    '',
    transcriptText || '(empty transcription)'
  ].join('\n');
}

async function run() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  if (!args.url) {
    throw new Error('Missing required argument: --url');
  }
  if (!isLikelyYoutubeUrl(args.url)) {
    throw new Error('Invalid URL: only youtube.com / youtu.be links are supported');
  }
  if (args.downloadMode === 'video' && !args.noTranscribe) {
    throw new Error('Video mode only supports --no-transcribe. Use --download-mode=audio for transcription.');
  }

  const outDir = path.resolve(args.outDir);
  ensureDir(outDir);

  if (args.audioFormat && !commandExists('ffmpeg', '-version')) {
    throw new Error('ffmpeg is required when --audio-format is set');
  }

  const ytDlpBinary = await ensureYtDlpBinary(args.ytDlpBin);
  const ytDlpWrap = new YTDlpWrap(ytDlpBinary);

  console.log('Fetching video metadata...');
  const metadata = await ytDlpWrap.getVideoInfo([args.url, '--no-playlist', '-f', 'b']);

  const safeBase = sanitizeFilePart(`${metadata.title || 'youtube_video'}_${metadata.id || 'unknown'}`);
  const outputTemplate = path.join(outDir, `${safeBase}.%(ext)s`);

  console.log(`Downloading ${args.downloadMode} with yt-dlp...`);
  const dlArgs = [
    args.url,
    '--no-playlist',
    '-o',
    outputTemplate
  ];
  if (args.downloadMode === 'video') {
    const hasFfmpeg = commandExists('ffmpeg', '-version');
    if (hasFfmpeg) {
      dlArgs.push('-f', 'bv*+ba/b', '--merge-output-format', 'mp4');
    } else {
      dlArgs.push('-f', 'b');
    }
  } else {
    dlArgs.push('-f', 'bestaudio/best');
    if (args.audioFormat) {
      dlArgs.push('-x', '--audio-format', args.audioFormat);
    }
  }
  if (args.proxy) {
    dlArgs.push('--proxy', args.proxy);
  }
  if (args.cookies) {
    dlArgs.push('--cookies', args.cookies);
  }

  await ytDlpWrap.execPromise(dlArgs);

  const preferredExt = args.downloadMode === 'audio' ? args.audioFormat : 'mp4';
  const mediaPath = pickDownloadedFile(outDir, safeBase, preferredExt);
  if (!mediaPath || !fs.existsSync(mediaPath)) {
    throw new Error('Media file not found after download');
  }

  console.log(`Media ready: ${mediaPath}`);

  let transcriptText = '';
  let transcriptRaw = null;

  if (!args.noTranscribe) {
    const apiKey = process.env.OPENAI_API_KEY || '';
    if (!apiKey) {
      throw new Error('OPENAI_API_KEY is required for transcription. Use --no-transcribe to skip.');
    }

    console.log(`Transcribing with OpenAI model: ${args.model} ...`);
    const client = new OpenAI({ apiKey });
    const transcription = await client.audio.transcriptions.create({
      file: fs.createReadStream(mediaPath),
      model: args.model,
      language: args.language || undefined,
      response_format: 'verbose_json'
    });

    transcriptText = String(transcription.text || '').trim();
    transcriptRaw = transcription;
  }

  const timestamp = getTimestampMinuteString();
  const prefix = path.join(outDir, `${safeBase}_${timestamp}`);
  const jsonPath = `${prefix}.json`;
  const mdPath = `${prefix}.md`;
  const txtPath = `${prefix}.txt`;

  const payload = {
    generatedAt: new Date().toISOString(),
    source: {
      url: args.url,
      title: metadata.title || '',
      id: metadata.id || '',
      uploader: metadata.uploader || metadata.channel || '',
      durationSeconds: Number(metadata.duration || 0)
    },
    media: {
      mode: args.downloadMode,
      path: mediaPath,
      format: path.extname(mediaPath).replace('.', '').toLowerCase(),
      keep: args.keepAudio
    },
    transcription: {
      enabled: !args.noTranscribe,
      model: args.noTranscribe ? '' : args.model,
      language: args.language || '',
      text: transcriptText,
      raw: transcriptRaw
    }
  };

  fs.writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.writeFileSync(mdPath, `${buildMarkdownReport({
    metadata,
    transcriptText,
    sourceUrl: args.url,
    mediaPath,
    model: args.noTranscribe ? '' : args.model,
    downloadMode: args.downloadMode
  })}\n`, 'utf8');

  if (!args.noTranscribe) {
    fs.writeFileSync(txtPath, `${transcriptText}\n`, 'utf8');
  }

  if (!args.keepAudio && !args.noTranscribe) {
    fs.unlinkSync(mediaPath);
    console.log(`Removed temporary media: ${mediaPath}`);
  }

  console.log('Done. Output files:');
  console.log(`- JSON: ${jsonPath}`);
  console.log(`- MD:   ${mdPath}`);
  if (!args.noTranscribe) {
    console.log(`- TXT:  ${txtPath}`);
  }
}

run().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exit(1);
});
