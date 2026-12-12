import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = join(root, '.setup');
const stateFile = join(directory, 'state.json');
const configFile = join(directory, 'wrangler.json');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

function write(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
}

export function ownerSetting(input) {
  const owner = String(input ?? '').trim();
  if (/^[1-9][0-9]{0,19}$/.test(owner)) return { OWNER_X_ID: owner };
  if (/^@?[a-z0-9_]{1,15}$/i.test(owner)) return { OWNER_X_HANDLE: owner.replace(/^@/, '').toLowerCase() };
  throw Error('Specify --owner @your_handle or a numeric X user ID.');
}

function wrangler(...args) {
  const cli = join(root, 'node_modules/wrangler/bin/wrangler.js');
  if (!existsSync(cli)) throw Error('Run npm ci in the repository first.');
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 8e6,
    env: { ...process.env, CI: 'true', NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' },
  });
  if (result.error) throw result.error;
  return { ok: result.status === 0, output: result.stdout, error: result.stderr };
}

function jsonResult(result, action) {
  if (!result.ok) throw Error(action + '\n' + result.error.trim());
  return JSON.parse(result.output.trim());
}

export function workersOrigin(output, name) {
  for (const matched of output.matchAll(/https:\/\/[a-z\d.-]+\.workers\.dev\b/gi)) {
    const host = new URL(matched[0]).hostname;
    const labels = host.split('.');
    if (labels.length === 4 && labels[0] === name) return 'https://' + host;
  }
  throw Error('Could not identify the workers.dev URL in Wrangler output. Verify your workers.dev subdomain is enabled and rerun deploy.');
}

function currentVersions(name, accountId) {
  const context = '--config';
  // Pin the account even when a login has access to multiple Cloudflare accounts.
  const previous = process.env.CLOUDFLARE_ACCOUNT_ID;
  process.env.CLOUDFLARE_ACCOUNT_ID = accountId;
  try {
    const result = wrangler('versions', 'list', '--name', name, '--json', context, join(root, 'wrangler.jsonc'));
    // Wrangler treats both API codes as "this Worker does not exist".
    const reported = result.error + result.output;
    if (!result.ok && /\b(?:10007|10090)\b/.test(reported)) return null;
    return jsonResult(result, 'Unable to check the existing Worker. No deployment was attempted.');
  } finally {
    if (previous === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
    else process.env.CLOUDFLARE_ACCOUNT_ID = previous;
  }
}

function publicRequest(url, init = {}) {
  return fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000), ...init });
}

async function managedHealth(origin, id) {
  const response = await publicRequest(origin + '/health');
  if (!response.ok) throw Error('Health endpoint returned ' + response.status);
  const health = await response.json();
  if (health.service !== 'twitter-x-mcp' || health.installation_id !== id) {
    throw Error('The public Worker does not match this installation checkpoint.');
  }
  return health;
}

function generatedConfig(state) {
  const template = read(join(root, 'wrangler.jsonc'));
  // Wrangler can write auto-provisioned KV ids back into the config.
  const kv = existsSync(configFile) ? read(configFile).kv_namespaces : template.kv_namespaces;
  return { ...template, main: '../src/index.ts', name: state.name, account_id: state.account,
    kv_namespaces: kv, vars: { ...state.owner, INSTALLATION_ID: state.id, ...(state.origin && { PUBLIC_ORIGIN: state.origin }) } };
}

function publish(state) {
  write(configFile, generatedConfig(state));
  const result = wrangler('deploy', '--config', configFile, '--tag', state.id);
  if (!result.ok) throw Error('Wrangler deployment failed:\n' + result.output + result.error);
  return workersOrigin(result.output, state.name);
}

async function deploy(options) {
  const previous = existsSync(stateFile) ? read(stateFile) : null;
  if (!previous && existsSync(configFile)) throw Error('Found an existing .setup/wrangler.json without its checkpoint. Restore .setup/state.json before redeploying.');
  const name = options.name ?? previous?.name ?? 'twitter-x-mcp';
  if (!/^[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(name)) throw Error('Use a 2–63 character lowercase Worker name.');
  const owner = options.owner ? ownerSetting(options.owner) : previous?.owner ?? ownerSetting('');
  const identity = jsonResult(wrangler('whoami', '--json'), 'Cloudflare login required. Run npx wrangler login in your terminal.');
  const account = options.account ?? previous?.account ?? process.env.CLOUDFLARE_ACCOUNT_ID ??
    (identity.accounts?.length === 1 ? identity.accounts[0].id : undefined);
  if (!account || !identity.accounts?.some((candidate) => candidate.id === account)) {
    throw Error('Select an accessible account with --account ID. Run npx wrangler whoami to see the options.');
  }
  if (previous && (previous.name !== name || previous.account !== account ||
      JSON.stringify(previous.owner) !== JSON.stringify(owner))) {
    throw Error('The name, account or owner differs from this installation. Use a separate checkout for another installation.');
  }
  const versions = currentVersions(name, account);
  if (versions !== null) {
    if (!previous) throw Error('A Worker with this name already exists. Restore its .setup checkpoint or choose another --name.');
    const tagged = versions.some((version) => version.annotations?.['workers/tag'] === previous.id);
    if (!tagged) {
      if (!previous.origin) throw Error('Existing Worker cannot be identified. No changes made.');
      await managedHealth(previous.origin, previous.id);
    }
  } else if (previous?.origin) {
    throw Error('The saved Worker is missing from the account. Check the saved installation and account before reinstalling.');
  }
  const state = previous ?? { name, account, owner, id: randomUUID().replaceAll('-', '').slice(0, 24), origin: null };
  write(stateFile, state);
  const origin = publish(state);
  if (!state.origin) {
    state.origin = origin;
    write(stateFile, state);
    publish(state); // Set the actual PUBLIC_ORIGIN after workers.dev assigns its hostname.
  } else if (origin !== state.origin) throw Error('Unexpected workers.dev URL: ' + origin);
  console.log('Worker deployed at ' + state.origin);
  connectionInfo(state);
}

function connectionInfo(state) {
  if (!state?.origin) throw Error('No deployed URL recorded yet. Run the deploy step first.');
  console.log('X Web App website: ' + state.origin);
  console.log('X Web App callback: ' + state.origin + '/oauth/x/callback');
  console.log('Cloudflare Worker settings: https://dash.cloudflare.com/' + state.account + '/workers/services/view/' + state.name + '/production/settings');
  console.log('Add X_CLIENT_ID and X_CLIENT_SECRET as Secret bindings. Enter their values privately in Cloudflare.');
  console.log('For a client that uses a bearer token, also set MCP_BEARER_TOKEN the same way, then open ' + state.origin + '/link');
  console.log('MCP URL: ' + state.origin + '/mcp');
}

export async function verify(state) {
  if (!state?.origin) throw Error('No saved deployment URL; run deploy first.');
  const origin = state.origin;
  const health = await managedHealth(origin, state.id);
  const mcp = origin + '/mcp';
  const unauth = await publicRequest(mcp, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{}' });
  const challenge = unauth.headers.get('WWW-Authenticate') ?? '';
  const resourceUrl = /resource_metadata="([^"]+)"/i.exec(challenge)?.[1];
  if (unauth.status !== 401 || !resourceUrl || new URL(resourceUrl).origin !== origin) throw Error('MCP authentication challenge is missing or unexpected.');
  const resourceResponse = await publicRequest(resourceUrl);
  if (!resourceResponse.ok) throw Error('Protected resource discovery failed.');
  const resource = await resourceResponse.json();
  if (resource.resource !== mcp || !resource.authorization_servers?.includes(origin)) throw Error('Unexpected OAuth protected-resource metadata.');
  const response = await publicRequest(origin + '/.well-known/oauth-authorization-server');
  const auth = await response.json();
  if (!response.ok || auth.issuer !== origin || auth.registration_endpoint !== origin + '/oauth/register' ||
      auth.authorization_endpoint !== origin + '/authorize' || auth.token_endpoint !== origin + '/oauth/token' ||
      !auth.code_challenge_methods_supported?.includes('S256')) throw Error('OAuth discovery, registration or PKCE is missing.');
  console.log('Verified deployment identity, OAuth metadata, DCR endpoint, PKCE and unauthorized MCP challenge.');
  console.log(health.configured ? 'Both X secret bindings are present. Approve the owner account from your MCP client, then call x_get_me.' :
    'X credential bindings still need to be set in Cloudflare. Verified public endpoints only.');
  return health;
}

async function run() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    name: { type: 'string' }, account: { type: 'string' }, owner: { type: 'string' }, live: { type: 'boolean' },
  } });
  const [command = 'status'] = positionals;
  if (positionals.length > 1) throw Error('Run one setup command at a time.');
  const state = existsSync(stateFile) ? read(stateFile) : null;
  switch (command) {
    case 'status':
      console.log(state ? JSON.stringify(state, null, 2) : 'No saved installation in this checkout.');
      if (values.live) await verify(state);
      break;
    case 'connect': connectionInfo(state); break;
    case 'verify': await verify(state); break;
    case 'deploy': {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const lock = join(directory, 'deploy.lock');
      try { writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        throw Error('Another install owns .setup/deploy.lock. If the recorded PID is no longer active, remove that lock and resume.');
      }
      try { await deploy(values); } finally { rmSync(lock, { force: true }); }
      break;
    }
    default: throw Error('Commands: status [--live], deploy [--owner @handle] [--name name] [--account id], connect, verify.');
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(resolve(process.argv[1]))).href === import.meta.url) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
