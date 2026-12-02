import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { stringify } from 'yaml';
import { auditedWindowsAcpStartup } from '../dist/domains/cats/services/agents/providers/acp/bootstrap/acp-bootstrap-startup-policy.js';
import { grantAgentAdapterDshDesktop } from '../dist/domains/plugin/declared/agent-adapter-native/agent-adapter-dsh-native-grant.js';
import { DSH_DESKTOP_RUNTIME } from '../dist/routes/dsh-desktop-runtime.js';
import { resolveDshDesktopLaunch } from '../dist/utils/dsh-desktop-launch.js';

const desktop = process.env.CLOWDER_DSH_TEST_DESKTOP_ROOT;
const archive = process.env.CLOWDER_DSH_CANDIDATE_ARCHIVE;

test(
  'independent DSH adapter refuses an invalid configured Windows bootstrap before launching',
  { skip: process.platform !== 'win32' || !desktop, timeout: 60_000 },
  async (t) => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'dsh-adapter-strict-bootstrap-'));
    t.after(() => rm(projectRoot, { recursive: true, force: true, maxRetries: 3 }));
    const oldConfigRoot = process.env.CAT_CAFE_CONFIG_ROOT;
    const oldBootstrapRoot = process.env.CAT_CAFE_DSH_ACP_BOOTSTRAP_ROOT;
    process.env.CAT_CAFE_CONFIG_ROOT = projectRoot;
    process.env.CAT_CAFE_DSH_ACP_BOOTSTRAP_ROOT = 'not-an-absolute-root';
    t.after(() => {
      if (oldConfigRoot === undefined) delete process.env.CAT_CAFE_CONFIG_ROOT;
      else process.env.CAT_CAFE_CONFIG_ROOT = oldConfigRoot;
      if (oldBootstrapRoot === undefined) delete process.env.CAT_CAFE_DSH_ACP_BOOTSTRAP_ROOT;
      else process.env.CAT_CAFE_DSH_ACP_BOOTSTRAP_ROOT = oldBootstrapRoot;
    });

    const home = join(projectRoot, '.cat-cafe', 'dsh-desktop', 'fixture');
    const nativeHome = join(projectRoot, 'fixture-native-home');
    const nativeCwd = join(nativeHome, 'profiles', 'desktop');
    const credentialPath = join(nativeHome, '.credentials.yaml');
    const packageRoot = join(projectRoot, 'fixture-package');
    const asset = join(packageRoot, 'src', 'dsh-l0-series.mjs');
    await Promise.all([home, nativeCwd, dirname(asset)].map((path) => mkdir(path, { recursive: true })));
    const bridge = join(dirname(home), 'credentials.mjs');
    const patch = join(home, 'member.patch.yml');
    const command = join(desktop, 'resources/runtime/cli/bin/dsh.cmd');
    const nativeScope = dirname(dirname(dirname(resolveDshDesktopLaunch(command, []).args[1])));
    await Promise.all([
      writeFile(credentialPath, '{}\n'),
      writeFile(bridge, DSH_DESKTOP_RUNTIME),
      writeFile(asset, 'export function apply() {}\n'),
      writeFile(
        patch,
        stringify([
          { id: 'credentials', disabled: true },
          {
            insert: [
              {
                id: 'clowder-desktop-credentials',
                name: pathToFileURL(bridge).href,
                config: { nativeScope, nativeHome, nativeCwd, credentialPath },
              },
            ],
          },
          { id: 'acp', config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } },
        ]),
      ),
    ]);
    const instructions = 'DSH strict bootstrap fixture';
    const sessionId = 'fixture-session';
    const activation = new AbortController();
    t.after(() => activation.abort());
    const runtime = grantAgentAdapterDshDesktop({
      action: 'openSession',
      catId: 'fixture',
      packageRoot,
      activationSignal: activation.signal,
      hostSession: {
        sessionId,
        cwd: projectRoot,
        instructions,
        hostOptions: {
          registeredAcpLaunch: {
            projectRoot,
            config: { command, startupArgs: ['--profile', 'acp', '--patch', patch], transport: 'stdio' },
            environment: { DSH_HOME: home },
          },
        },
      },
    });
    assert.ok(runtime?.acp);
    t.after(() => runtime.acp.release(sessionId));
    await assert.rejects(
      runtime.acp.open(
        {
          hostSessionId: sessionId,
          startup: {
            moduleUrl: pathToFileURL(asset).href,
            config: {
              body: instructions,
              marker: '<!-- clowder-l0:' + createHash('sha256').update(instructions).digest('hex') + ' -->',
            },
          },
        },
        t.signal,
      ),
      /dsh_setup_bootstrap_root_invalid/,
    );
  },
);

test(
  'the audited Desktop startup admits only the issued independent DSH L0 overlay',
  { skip: process.platform !== 'win32' || !desktop || !archive || parse(desktop).root !== parse(process.cwd()).root },
  async (t) => {
    const root = await mkdtemp(join(process.cwd(), 'dsh-adapter-overlay-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const profile = join(root, 'profile');
    const nativeHome = join(root, 'native');
    const nativeCwd = join(nativeHome, 'profiles', 'desktop');
    const credentialPath = join(nativeHome, '.credentials.yaml');
    await Promise.all([profile, nativeCwd].map((path) => mkdir(path, { recursive: true })));
    const desktopLaunch = resolveDshDesktopLaunch(join(desktop, 'resources/runtime/cli/bin/dsh.cmd'), []);
    const nativeScope = dirname(dirname(dirname(desktopLaunch.args[1])));
    const token = randomUUID();
    const bridge = join(root, 'credentials.mjs');
    const binding = join(profile, `dsh-binding-${token}.patch.yml`);
    const patch = join(profile, `dsh-identity-${token}.patch.json`);
    const asset = join(profile, `dsh-l0-${token}.mjs`);
    const body = 'Isolated role';
    const marker = `<!-- clowder-l0:${createHash('sha256').update(body).digest('hex')} -->`;
    await Promise.all([
      writeFile(credentialPath, '{}\n'),
      writeFile(bridge, DSH_DESKTOP_RUNTIME),
      writeFile(
        binding,
        stringify([
          {
            insert: [
              {
                id: 'clowder-desktop-credentials',
                name: pathToFileURL(bridge).href,
                config: { nativeScope, nativeHome, nativeCwd, credentialPath },
              },
            ],
          },
          { id: 'acp', config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } },
        ]),
      ),
      writeFile(asset, execFileSync('tar', ['-xOf', archive, 'package/src/dsh-l0-series.mjs'])),
      writeFile(
        patch,
        JSON.stringify([
          { insert: [{ id: 'clowder-l0-series', name: pathToFileURL(asset).href, config: { body, marker } }] },
        ]),
      ),
    ]);
    const args = [...desktopLaunch.args, '--profile', 'acp', '--patch', binding, '--patch', patch];
    const env = { ...desktopLaunch.env, DSH_HOME: profile };
    const classify = () => auditedWindowsAcpStartup(desktopLaunch.command, args, env, root);
    assert.equal(classify(), 'dsh-desktop-0.2.2-rc.5');
    await writeFile(asset, 'export function apply() {}\n');
    assert.equal(classify(), undefined);
  },
);
