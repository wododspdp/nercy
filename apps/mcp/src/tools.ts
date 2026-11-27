/**
 * The Nercy MCP tools (docs/agent/INTERFACE.md, "MCP tools"). Each tool is a thin call of the CLI: it builds an
 * argument array for `ops <command>`, runs it through the `Runner` and returns the CLI's JSON envelope unchanged
 * (`{status, code, meta, errors, warnings, result?}`, contract/output.schema.json). The server computes nothing and
 * adds no numbers of its own.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { absFrom, insideRoot, isInside, PathError, resolveTarget, type Target } from './paths.js';
import type { Runner, RunOutcome } from './runner.js';

export const SERVER_NAME = 'nercy';
export const SERVER_VERSION = '0.2.0';

/** appended to every tool description: the agent reads these rules every time it picks a tool */
export const TRUST_RULES =
  'Trust rules: every number comes from this tool\'s output — never supply, round away or adjust numbers yourself. '
  + 'Never present a number to the founder without its interval and its source (measured / assumed / gap). '
  + 'A gap is not zero: a missing number is "unknown", say which data would fill it. '
  + 'Say "recommend" only when the output itself recommends; otherwise report what the numbers say and what is missing. '
  + 'Errors and warnings in the envelope are part of the answer — relay them, do not hide them.';

const TARGET_DOC = 'Give exactly one of "workspace" (a Nercy workspace directory with nercy.json, made by nercy_start) or "model" (a model package .json). Relative paths resolve against the server\'s working directory; other paths must stay inside the workspace (or the model\'s directory).';

const target = {
  workspace: z.string().min(1).optional().describe('Nercy workspace directory (contains nercy.json)'),
  model: z.string().min(1).optional().describe('model package file (model.json)'),
};
const run = {
  R: z.number().int().min(1).max(10_000).optional().describe('replications (CLI default when omitted)'),
  seed: z.number().int().min(0).max(2 ** 31 - 1).optional().describe('random seed'),
  warmup: z.number().nonnegative().finite().optional().describe('warm-up time, model time units'),
  horizon: z.number().positive().finite().optional().describe('run horizon, model time units'),
};
const metric = z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/, 'a metric name such as leadP95, leadMean, throughput').optional();
const minEffect = z.number().nonnegative().finite().optional().describe('materiality threshold, % of the base mean');
const relPaths = z.array(z.string().min(1)).max(20);

type Input = Record<string, unknown>;

function runFlags(i: Input): string[] {
  const out: string[] = [];
  for (const k of ['R', 'seed', 'warmup', 'horizon'] as const) if (i[k] !== undefined) out.push(`--${k}`, String(i[k]));
  return out;
}

/** the CLI said it does not know the command — it is not in this version of the repository */
export function isMissingCommand(doc: unknown, cmd: string): boolean {
  if (typeof doc !== 'object' || doc === null) return false;
  const d = doc as { status?: unknown; meta?: { tool?: unknown }; errors?: Array<{ code?: unknown; text?: unknown }> };
  if (d.status !== 'error' || d.meta?.tool !== 'ops' || !Array.isArray(d.errors)) return false;
  return d.errors.some((e) => e.code === 'E_ARGS' && typeof e.text === 'string' && e.text.includes(`«${cmd}»`));
}

export function notAvailable(cmd: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `ops ${cmd} is not available in this version of Nercy (the CLI does not know the command "${cmd}"). Update the clone (git pull) and try again; meanwhile use nercy_validate, nercy_explain, nercy_readiness and nercy_agent_fit.` }],
  };
}

const fail = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/** stdout of the CLI → the envelope, or `undefined` when stdout is not one JSON document */
export function parseEnvelope(stdout: string): unknown {
  const s = stdout.trim();
  if (s === '') return undefined;
  try { return JSON.parse(s) as unknown; } catch { return undefined; }
}

/** mixed output (stdout and stderr in one log file): the first top-level pretty-printed JSON object in it */
export function parseEnvelopeLoose(text: string): unknown {
  const whole = parseEnvelope(text);
  if (whole !== undefined) return whole;
  const m = /^\{[\s\S]*?^\}/m.exec(text);
  return m === null ? undefined : parseEnvelope(m[0]);
}

export function toResult(cmd: string, o: RunOutcome): CallToolResult {
  if (o.timedOut) return fail(`ops ${cmd} did not finish in time and was stopped. Try fewer replications (R) or a shorter horizon.`);
  const doc = parseEnvelope(o.stdout);
  if (doc === undefined) {
    const tail = o.stderr.trim().slice(-2000);
    return fail(`ops ${cmd} returned no JSON envelope (exit code ${o.exitCode ?? 'none'}).${tail !== '' ? `\nstderr:\n${tail}` : ''}`);
  }
  if (isMissingCommand(doc, cmd)) return notAvailable(cmd);
  const status = (doc as { status?: unknown }).status;
  return { isError: status === 'error', content: [{ type: 'text', text: JSON.stringify(doc) }] };
}

export interface ServerOptions {
  runner: Runner;
  /** base for relative paths (the server's working directory by default) */
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** how long nercy_view waits for the URL */
  viewWaitMs?: number;
}

interface Spec {
  name: string;
  title: string;
  cmd: string;
  description: string;
  shape: z.ZodRawShape;
  /** CLI arguments after the command word; throws PathError on a rejected path */
  args(i: Input, t: Target): string[];
}

const SPECS: Spec[] = [
  {
    name: 'nercy_next', title: 'Where are we (Nercy)', cmd: 'next',
    description: 'The single "where are we" report for a founder\'s model: completeness score with its parts, what sticks out (with numbers, intervals and sources from the engine), what is missing and how to get it, which claims are locked until which data, gap statuses, and 1–3 next quests. Call it after every change to the model and start the conversation from its quests.',
    shape: { ...target, log: z.string().min(1).optional().describe('event log inside the workspace, for the backtest part') },
    args: (i, t) => [t.workspace ?? t.model, '--json', ...(i['log'] !== undefined ? ['--log', insideRoot(t, i['log'] as string, 'log')] : [])],
  },
  {
    name: 'nercy_validate', title: 'Validate a model (Nercy)', cmd: 'validate',
    description: 'Check a model package against the contract and the linter: errors (the model cannot run) and warnings (e.g. numbers without a source). No simulation. Run it after every edit of model.json, before any other tool.',
    shape: { ...target },
    args: (_i, t) => [t.model],
  },
  {
    name: 'nercy_explain', title: 'Explain a model (Nercy)', cmd: 'explain',
    description: 'Run the model and explain it: bottleneck, wait causes, headline numbers with intervals, levers (tornado) and robustness. noLevers skips the tornado (much faster).',
    shape: { ...target, ...run, noLevers: z.boolean().optional().describe('skip the lever tornado (faster)'), anonymize: z.boolean().optional().describe('replace people ids/labels with "Employee N"') },
    args: (i, t) => [t.model, ...(i['noLevers'] === true ? ['--no-levers'] : []), ...(i['anonymize'] === true ? ['--anonymize'] : []), ...runFlags(i)],
  },
  {
    name: 'nercy_readiness', title: 'Decision readiness (Nercy)', cmd: 'readiness',
    description: 'How ready the model is for a decision: which numbers are measured vs assumed vs gaps. With voi=true also runs value-of-information: what to measure first, how many observations, when to stop (variants are optional variant files inside the workspace).',
    shape: { ...target, ...run, voi: z.boolean().optional().describe('value of information (runs the model)'), variants: relPaths.optional().describe('variant files for --voi'), metric: metric.describe('decision metric (with voi)'), minEffect },
    args: (i, t) => {
      const voi = i['voi'] === true;
      const variants = (i['variants'] as string[] | undefined) ?? [];
      if (!voi && (variants.length > 0 || i['metric'] !== undefined || i['minEffect'] !== undefined || runFlags(i).length > 0)) throw new PathError('variants, metric, minEffect and run options of nercy_readiness need voi=true');
      return [t.model, ...variants.map((v) => insideRoot(t, v, 'variant')), ...(voi ? ['--voi'] : []), ...(i['metric'] !== undefined ? ['--metric', i['metric'] as string] : []), ...(i['minEffect'] !== undefined ? ['--min-effect', String(i['minEffect'])] : []), ...runFlags(i)];
    },
  },
  {
    name: 'nercy_agent_fit', title: 'Where an AI agent fits (Nercy)', cmd: 'agent-fit',
    description: 'For every step: "formalize the process first" / "a rule or script is enough" / "agent candidate" / "agent does not pay off", with reasons and the gain for the whole process. An agent is a candidate only where the output says so — never upgrade the class yourself.',
    shape: { ...target, ...run, metric: z.enum(['leadMean', 'leadP95']).optional(), exception: z.string().min(1).max(200).optional().describe('exception class to price'), config: z.string().min(1).optional().describe('thresholds file inside the workspace (default contract/agent-fit.json)') },
    args: (i, t) => [t.model, ...(i['metric'] !== undefined ? ['--metric', i['metric'] as string] : []), ...(i['exception'] !== undefined ? ['--exception', i['exception'] as string] : []), ...(i['config'] !== undefined ? ['--config', insideRoot(t, i['config'] as string, 'config')] : []), ...runFlags(i)],
  },
  {
    name: 'nercy_compare', title: 'Compare variants (Nercy)', cmd: 'compare',
    description: 'Compare the base model with 1+ variant files (inside the workspace / the model\'s directory) on a metric, with intervals, a materiality threshold and robustness of the conclusion. A variant is better only when the envelope says the difference holds.',
    shape: { ...target, ...run, variants: relPaths.min(1).describe('variant model files'), metric: metric.describe('metric, e.g. leadP95 (CLI default when omitted)'), minEffect },
    args: (i, t) => [t.model, ...(i['variants'] as string[]).map((v) => insideRoot(t, v, 'variant')), ...(i['metric'] !== undefined ? ['--metric', i['metric'] as string] : []), ...(i['minEffect'] !== undefined ? ['--min-effect', String(i['minEffect'])] : []), ...runFlags(i)],
  },
];

export const TOOL_NAMES = ['nercy_start', ...SPECS.map((s) => s.name), 'nercy_view'] as const;

export function createNercyServer(opts: ServerOptions): McpServer {
  const cwd = opts.cwd ?? process.cwd();
  const env = opts.env ?? process.env;
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool('nercy_start', {
    title: 'Start a founder workspace (Nercy)',
    description: `Create a new Nercy workspace directory: nercy.json, a minimal valid model.json, sources.md, journal.md, data/, out/. Refuses to overwrite an existing workspace. Then interview the founder by the Nercy Method and call nercy_next. ${TRUST_RULES}`,
    inputSchema: { workspace: z.string().min(1).describe('directory to create the workspace in (must not already be a workspace)') },
  }, async (i) => {
    let dir: string;
    try {
      dir = absFrom(cwd, i.workspace);
      const r = env['NERCY_MCP_ROOT'];
      if (r !== undefined && r !== '' && !isInside(r, dir)) throw new PathError(`path ${dir} is outside NERCY_MCP_ROOT (${r})`);
    } catch (e) { return fail(`rejected: ${(e as Error).message}`); }
    return toResult('start', await opts.runner.run(['start', dir, '--json']));
  });

  for (const s of SPECS) {
    server.registerTool(s.name, { title: s.title, description: `${s.description} ${TARGET_DOC} ${TRUST_RULES}`, inputSchema: s.shape }, async (i: Input) => {
      let args: string[];
      try {
        const t = resolveTarget(i as { workspace?: string; model?: string }, cwd, env);
        args = [s.cmd, ...s.args(i, t)];
      } catch (e) {
        if (e instanceof PathError) return fail(`rejected: ${e.message}`);
        throw e;
      }
      return toResult(s.cmd, await opts.runner.run(args));
    });
  }

  server.registerTool('nercy_view', {
    title: 'Show the picture to the founder (Nercy)',
    description: `Start the local Nercy UI in picture mode for the model (process map coloured by evidence, what sticks out, completeness and quests) as a background process and return its local URL. Use it when the founder loses the thread. Read-only by default. ${TARGET_DOC} ${TRUST_RULES}`,
    inputSchema: { ...target, port: z.number().int().min(1024).max(65535).optional(), open: z.boolean().optional().describe('open the browser on the founder\'s machine (default true)') },
  }, async (i) => {
    let args: string[];
    try {
      const t = resolveTarget(i, cwd, env);
      args = ['view', t.workspace ?? t.model, ...(i.port !== undefined ? ['--port', String(i.port)] : []), ...(i.open === false ? ['--no-open'] : [])];
    } catch (e) {
      if (e instanceof PathError) return fail(`rejected: ${e.message}`);
      throw e;
    }
    const o = await opts.runner.startDetached(args, { waitMs: opts.viewWaitMs ?? 60_000 });
    if (o.kind === 'exited') {
      const doc = parseEnvelopeLoose(o.output);
      if (isMissingCommand(doc, 'view')) return notAvailable('view');
      if (doc !== undefined) return { isError: true, content: [{ type: 'text', text: JSON.stringify(doc) }] };
      return fail(`ops view exited (code ${o.exitCode ?? 'none'}) before showing a URL.\n${o.output.trim().slice(-2000)}`);
    }
    if (o.kind === 'timeout') return fail(`ops view started (pid ${o.pid}) but printed no local URL within the wait; its output is in ${o.log}`);
    const doc = { status: 'ok', code: 0, meta: { tool: 'nercy_view' }, errors: [], warnings: [], result: { url: o.url, pid: o.pid, log: o.log } };
    return { content: [{ type: 'text', text: JSON.stringify(doc) }] };
  });

  return server;
}
