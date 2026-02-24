function normalizeArgs(args) {
  if (!Array.isArray(args)) return [];
  return args.map((x) => String(x || '').trim()).filter(Boolean);
}

function dedupeArgs(args) {
  return [...new Set(args)];
}

function getContainerSafeArgs() {
  if (process.platform !== 'linux') return [];
  return ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'];
}

function getChromiumPath() {
  const v = String(process.env.CHROMIUM_PATH || '').trim();
  return v || '';
}

function mergeChromiumArgs(existing) {
  return dedupeArgs([...normalizeArgs(existing), ...getContainerSafeArgs()]);
}

export function withChromiumLaunchOptions(options = {}) {
  const out = { ...options };
  const chromiumPath = getChromiumPath();
  if (chromiumPath) out.executablePath = chromiumPath;

  const args = mergeChromiumArgs(options.args);
  if (args.length > 0) out.args = args;
  return out;
}

export function withChromiumPersistentOptions(options = {}) {
  return withChromiumLaunchOptions(options);
}

