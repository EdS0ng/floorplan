// Claude Code and Codex: the skill notices which one is running it, and the map remembers, so its
// Ask bar and "Fix with …" prompts name the right one. Only Claude Code gets the CLAUDE.local.md note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lib, shopApp, run, readGraph, readJson, cleanup } from './helpers.mjs';
// fp2: for the Pi cases at the end
import vm from 'node:vm';
import { execFileSync, spawn } from 'node:child_process';
import { REPO, SKILL } from './helpers.mjs';

const { detectAgent, cliLabel } = await lib('agent.mjs');

test('Codex is recognised by the variables it sets for every command', () => {
  assert.equal(detectAgent({}, { CODEX_THREAD_ID: 'abc' }), 'codex');
  assert.equal(detectAgent({}, { CODEX_SESSION_ID: 'abc' }), 'codex');
  assert.equal(detectAgent({}, {}), 'claude');
  assert.equal(detectAgent({}, { CLAUDECODE: '1' }), 'claude');
});

test('--agent and FLOORPLAN_AGENT override the guess, and nonsense is ignored', () => {
  assert.equal(detectAgent({ agent: 'codex' }, {}), 'codex');
  assert.equal(detectAgent({ agent: 'Claude' }, { CODEX_THREAD_ID: 'abc' }), 'claude');
  assert.equal(detectAgent({}, { FLOORPLAN_AGENT: 'codex' }), 'codex');
  assert.equal(detectAgent({ agent: 'gpt' }, { CODEX_THREAD_ID: 'abc' }), 'codex');
});

test('a map built under Codex records it, and leaves the project notes alone', () => {
  const root = shopApp();
  try {
    run('scan.mjs', root);
    const out = run('build.mjs', root, '--agent', 'codex');
    assert.equal(readGraph(root).meta.agent, 'codex');
    assert.match(out, /AGENT {2}Codex/);
    assert.ok(!fs.existsSync(path.join(root, 'CLAUDE.local.md')), 'no CLAUDE.local.md');
    assert.ok(!fs.existsSync(path.join(root, 'AGENTS.md')), 'no AGENTS.md');
  } finally { cleanup(root); }
});

test('a map built under Claude Code records it, and adds the CLAUDE.local.md note only when asked', () => {
  const root = shopApp();
  const notes = path.join(root, 'CLAUDE.local.md');
  try {
    run('scan.mjs', root);
    assert.match(run('build.mjs', root, '--agent', 'claude'), /CLAUDE\.LOCAL\.MD {2}not added/);
    assert.equal(readGraph(root).meta.agent, 'claude');
    assert.ok(!fs.existsSync(notes), 'no CLAUDE.local.md until the user says yes');
    run('build.mjs', root, '--agent', 'claude', '--claude-md');
    assert.match(fs.readFileSync(notes, 'utf8'), /floorplan\/query\.mjs/);
  } finally { cleanup(root); }
});

test('a CLAUDE.local.md note that already exists is kept current, and the opt-out marker still wins', () => {
  const root = shopApp();
  const notes = path.join(root, 'CLAUDE.local.md');
  try {
    run('scan.mjs', root);
    fs.writeFileSync(notes, 'my notes\n\n<!-- floorplan:start -->\nold\n<!-- floorplan:end -->\n');
    run('build.mjs', root, '--agent', 'claude');
    const text = fs.readFileSync(notes, 'utf8');
    assert.match(text, /^my notes/);
    assert.match(text, /floorplan\/query\.mjs/);
    assert.doesNotMatch(text, /\nold\n/);
    fs.writeFileSync(notes, 'my notes\n<!-- floorplan:off -->\n');
    assert.match(run('build.mjs', root, '--agent', 'claude', '--claude-md'), /CLAUDE\.LOCAL\.MD {2}skipped \(opted out\)/);
    assert.equal(fs.readFileSync(notes, 'utf8'), 'my notes\n<!-- floorplan:off -->\n');
  } finally { cleanup(root); }
});

test('the copy for the Claude app always says Claude, whoever built the map', () => {
  const root = shopApp();
  try {
    run('scan.mjs', root);
    run('build.mjs', root, '--agent', 'codex', '--artifact', '--no-claude-md');
    const html = fs.readFileSync(path.join(root, 'floorplan', 'artifact.html'), 'utf8');
    assert.match(html, /"agent":"claude"/);
    assert.equal(readJson(path.join(root, 'floorplan', 'graph.json')).meta.agent, 'codex');
  } finally { cleanup(root); }
});

test("open.mjs names the program that answers questions, even when another one answers to the claude command (#95)", () => {
  assert.equal(cliLabel('claude', '2.0.14 (Claude Code)'), 'the Claude Code CLI');
  assert.equal(cliLabel('claude', ''), 'the Claude Code CLI');
  assert.equal(cliLabel('codex', 'codex-cli 0.46.0'), 'Codex');
  // a wrapper installed as `claude` says what it is in its --version
  assert.equal(cliLabel('claude', 'devin 3000.11.238'), 'devin, found as the claude command');
  assert.equal(cliLabel('codex', 'othertool v1.2.0'), 'othertool, found as the codex command');
  // text that isn't a program and its version leaves the usual name
  assert.equal(cliLabel('claude', 'unknown'), 'the Claude Code CLI');
});

// ---------- fp2: Pi ----------
// The Pi coding agent sets AI_AGENT=pi for every command it runs. The map records "pi", and everything that
// names an agent or answers questions treats it as it treats Claude Code, except the CLAUDE.local.md note:
// that file is Claude Code's, so a Pi build leaves it alone.

test('Pi is recognised by AI_AGENT=pi exactly, so Claude Code, which sets AI_AGENT too, stays Claude Code', () => {
  assert.equal(detectAgent({}, { AI_AGENT: 'pi' }), 'pi');
  assert.equal(detectAgent({}, { AI_AGENT: 'claude-code_something' }), 'claude');
  // Pi started from a Claude Code terminal still has Claude Code's own variable
  assert.equal(detectAgent({}, { AI_AGENT: 'pi', CLAUDECODE: '1' }), 'pi');
  // nothing that only starts with, ends with or contains "pi"
  for (const other of ['pi_1-2-3', 'pi-agent', 'pipeline', 'copilot', 'raspi', ' pi', 'PI', '']) assert.equal(detectAgent({}, { AI_AGENT: other }), 'claude', JSON.stringify(other));
});

test('--agent pi and FLOORPLAN_AGENT=pi name Pi, and naming another agent wins over AI_AGENT=pi', () => {
  assert.equal(detectAgent({ agent: 'pi' }, {}), 'pi');
  assert.equal(detectAgent({ agent: 'Pi' }, { CODEX_THREAD_ID: 'abc' }), 'pi');
  assert.equal(detectAgent({}, { FLOORPLAN_AGENT: 'pi' }), 'pi');
  assert.equal(detectAgent({}, { FLOORPLAN_AGENT: 'pi', AI_AGENT: 'claude-code_something' }), 'pi');
  assert.equal(detectAgent({ agent: 'claude' }, { AI_AGENT: 'pi' }), 'claude');
  assert.equal(detectAgent({}, { FLOORPLAN_AGENT: 'codex', AI_AGENT: 'pi' }), 'codex');
});

test('with Pi known, Codex is still recognised by its variables, and unattended mode still names no agent', () => {
  assert.equal(detectAgent({}, { CODEX_THREAD_ID: 'abc' }), 'codex');
  assert.equal(detectAgent({}, { CODEX_SESSION_ID: 'abc' }), 'codex');
  assert.equal(detectAgent({}, { CODEX_THREAD_ID: 'abc', AI_AGENT: 'claude-code_something' }), 'codex');
  assert.equal(detectAgent({}, { FLOORPLAN_UNATTENDED: '1' }), 'none');
  assert.equal(detectAgent({}, { FLOORPLAN_UNATTENDED: '1', AI_AGENT: 'pi' }), 'none');
  assert.equal(detectAgent({ agent: 'pi' }, { FLOORPLAN_UNATTENDED: '1' }), 'pi', 'naming an agent still wins');
});

/** This process's environment with AI_AGENT set, and nothing else in it that names an agent. */
function agentEnv(aiAgent) {
  const env = { ...process.env, AI_AGENT: aiAgent };
  for (const k of ['FLOORPLAN_AGENT', 'FLOORPLAN_UNATTENDED', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID']) delete env[k];
  return env;
}
/** build.mjs --json run in that environment, with no --agent: the agent is worked out from the environment. */
const buildAs = (root, aiAgent, ...args) => JSON.parse(execFileSync(process.execPath, [path.join(SKILL, 'scripts', 'build.mjs'), root, '--json', ...args], { encoding: 'utf8', stdio: 'pipe', env: agentEnv(aiAgent) }));

test('a map built under Pi records it, and leaves the project notes alone', () => {
  const root = shopApp();
  const notes = path.join(root, 'CLAUDE.local.md');
  try {
    run('scan.mjs', root);
    const out = run('build.mjs', root, '--agent', 'pi');
    assert.equal(readGraph(root).meta.agent, 'pi');
    assert.doesNotMatch(out, /CLAUDE\.LOCAL\.MD/);
    assert.doesNotMatch(out, /^AGENT {2}/m, 'no line about another agent, and nothing like "undefined"');
    assert.doesNotMatch(out, /undefined/);
    assert.ok(!fs.existsSync(notes), 'no CLAUDE.local.md');
    assert.ok(!fs.existsSync(path.join(root, 'AGENTS.md')), 'no AGENTS.md');
    assert.equal(JSON.parse(run('status.mjs', root, '--json')).agent, 'pi');
    // not when asked for either: the note is for Claude Code sessions
    assert.doesNotMatch(run('build.mjs', root, '--agent', 'pi', '--claude-md'), /CLAUDE\.LOCAL\.MD/);
    assert.ok(!fs.existsSync(notes), 'no CLAUDE.local.md with --claude-md');
    // and a note Claude Code keeps there is left exactly as it is
    const mine = 'my notes\n\n<!-- floorplan:start -->\nold\n<!-- floorplan:end -->\n';
    fs.writeFileSync(notes, mine);
    run('build.mjs', root, '--agent', 'pi', '--claude-md');
    assert.equal(fs.readFileSync(notes, 'utf8'), mine);
    assert.equal(readGraph(root).meta.agent, 'pi');
  } finally { cleanup(root); }
});

test('build.mjs works Pi out from AI_AGENT on its own, and Claude Code from its AI_AGENT', () => {
  const root = shopApp();
  try {
    run('scan.mjs', root);
    const pi = buildAs(root, 'pi');
    assert.equal(pi.agent, 'pi');
    assert.equal(pi.notes.claudeLocalMd, null, 'the notes were not touched');
    assert.doesNotMatch(pi.report, /CLAUDE\.LOCAL\.MD|^AGENT {2}/m);
    assert.equal(readGraph(root).meta.agent, 'pi');
    assert.ok(!fs.existsSync(path.join(root, 'CLAUDE.local.md')), 'no CLAUDE.local.md');
    const claude = buildAs(root, 'claude-code_something');
    assert.equal(claude.agent, 'claude');
    assert.match(claude.report, /CLAUDE\.LOCAL\.MD {2}not added/);
    assert.equal(readGraph(root).meta.agent, 'claude');
  } finally { cleanup(root); }
});

/** The viewer's agent labels, as the built page works them out (run against a pretend window). */
function agentLabels(html, { server, agent }) {
  const code = /const AGENT_ID = [\s\S]*?signIn: 'Run <code>claude<\/code>[^\n]*\n/.exec(html)?.[0];
  assert.ok(code, 'the page works out its agent labels in one place (const AGENT_ID … const AGENT)');
  return vm.runInNewContext(code + '\nAGENT', { window: { FLOORPLAN_SERVER: server }, G: { meta: { agent } } });
}

test("a Pi map's page uses the Claude names, and its copy for the Claude app says Claude", () => {
  const root = shopApp();
  try {
    run('scan.mjs', root);
    run('build.mjs', root, '--agent', 'pi', '--artifact');
    const html = fs.readFileSync(path.join(root, 'floorplan', 'index.html'), 'utf8');
    assert.match(html, /"agent":"pi"/);
    // opened as a file, with no server: the same labels a Claude Code map gets
    const A = agentLabels(html, { agent: 'pi' });
    assert.deepEqual({ ...A }, { ...agentLabels(html, { agent: 'claude' }) });
    assert.equal(A.id, 'claude');
    assert.equal(A.name, 'Claude');
    assert.equal(A.cli, 'the Claude Code CLI');
    for (const v of Object.values(A)) assert.doesNotMatch(String(v), /undefined/);
    // with the server, the CLI it found (or the one it wants) decides, as for any map
    assert.equal(agentLabels(html, { agent: 'pi', server: { engine: null, want: 'claude' } }).name, 'Claude');
    assert.equal(agentLabels(html, { agent: 'pi', server: { engine: 'codex', want: 'claude' } }).name, 'Codex');
    assert.match(fs.readFileSync(path.join(root, 'floorplan', 'artifact.html'), 'utf8'), /"agent":"claude"/);
    assert.equal(readGraph(root).meta.agent, 'pi');
  } finally { cleanup(root); }
});

test('questions on a Pi map run through the Claude Code CLI: Pi is not one of the programs that answer', async () => {
  const FAKE = path.join(REPO, 'tests', 'fixtures', 'fake-cli');
  const root = shopApp();
  const servers = [];
  /** Starts the map's server with these environment overrides; returns { base, token, page, calls }. */
  const serve = async (env) => {
    const log = path.join(root, `fake-${servers.length}.log`);
    const port = 20000 + Math.floor(Math.random() * 20000);
    const server = spawn(process.execPath, [path.join(root, 'floorplan', 'serve.mjs'), '--port', String(port), '--no-open'], {
      cwd: root, env: { ...process.env, FLOORPLAN_NO_PROMPTS: '1', FLOORPLAN_ENGINE: '', FAKE_LOG: log, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    servers.push(server);
    const base = await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`server didn't start: ${out}`)), 20000);
      server.stdout.on('data', (d) => { out += d; const m = /Floorplan: (http:\/\/\S+)/.exec(out); if (m) { clearTimeout(timer); resolve(m[1]); } });
      server.on('exit', (code) => reject(new Error(`server exited (${code}): ${out}`)));
    });
    const page = JSON.parse(/window\.FLOORPLAN_SERVER=(\{.*?\});/.exec(await (await fetch(base + '/')).text())[1]);
    return { base, token: page.token, page, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
  };
  const ask = async (s, question) => (await (await fetch(s.base + '/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-floorplan-token': s.token }, body: JSON.stringify({ question }) })).text())
    .split('\n\n').filter(Boolean).map((b) => ({ event: /^event: (\w+)/.exec(b)[1], data: JSON.parse(/^data: (.*)$/m.exec(b)[1]) }));
  try {
    run('scan.mjs', root);
    run('build.mjs', root, '--agent', 'pi');
    assert.equal(readGraph(root).meta.agent, 'pi');

    // both CLIs installed: the Claude Code CLI answers
    const both = await serve({ FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(FAKE, 'fake-codex.mjs') });
    assert.equal(both.page.engine, 'claude');
    assert.equal(both.page.want, 'claude');
    assert.equal(both.page.cli, true);
    const events = await ask(both, 'How do refunds work?');
    assert.equal(events.find((e) => e.event === 'answer')?.data.title, 'Refunds');
    const [call] = both.calls();
    assert.ok(call.args.includes('-p'), 'it ran the Claude Code CLI');
    assert.equal(call.input, 'How do refunds work?');

    // neither installed: it asks for the Claude Code CLI by name (open.mjs reads "want" from /api/health)
    const neither = await serve({ FLOORPLAN_CLAUDE: path.join(root, 'no-such-cli'), FLOORPLAN_CODEX: path.join(root, 'no-such-cli') });
    assert.equal(neither.page.engine, null);
    assert.equal(neither.page.want, 'claude');
    const health = await (await fetch(neither.base + '/api/health', { headers: { 'x-floorplan-token': neither.token } })).json();
    assert.equal(health.want, 'claude');
    const failure = (await ask(neither, 'Anything?')).find((e) => e.event === 'failure')?.data;
    assert.equal(failure.code, 'cli_missing');
    assert.match(failure.message, /Claude Code CLI not found/);

    // asking for Pi as the engine changes nothing: it isn't one
    const asked = await serve({ FLOORPLAN_ENGINE: 'pi', FLOORPLAN_CLAUDE: path.join(FAKE, 'fake-claude.mjs'), FLOORPLAN_CODEX: path.join(FAKE, 'fake-codex.mjs') });
    assert.equal(asked.page.engine, 'claude');
  } finally {
    // wait for the servers to exit first: on Windows their working folder can't be removed while they run
    await Promise.all(servers.filter((s) => s.exitCode === null).map((s) => new Promise((resolve) => { s.once('exit', resolve); s.kill(); })));
    cleanup(root);
  }
});
