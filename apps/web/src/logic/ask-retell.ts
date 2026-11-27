/**
 * U3-П10 (этап 13): проверка ПЕРЕСКАЗА результата, который написала LLM.
 *
 * Правило: каждое число в пересказе — из JSON-вывода выполненных команд, и интервал при нём не теряется.
 * Как держится (детерминированно, после LLM):
 *   - LLM пишет числа ссылками `{{s<шаг>:<путь в конверте>}}` — их подставляет код (`fmtNumber`), и если рядом с
 *     числом в выводе есть интервал (`intervalOf`), он подставляется вместе с числом — потерять его нельзя;
 *   - каждое число, написанное LLM прямо (без ссылки), сверяется с листами вывода (`writtenMatches`: округление
 *     до написанных знаков, «%» ↔ доля); нет в выводе — пересказ ОТКЛОНЁН;
 *   - число, у которого в выводе есть интервал, без своего интервала в тексте — ОТКЛОНЕНО («интервал потерян»).
 * Отклонённый пересказ не показывается; вместо него — сводка кодом (`fallbackSummary`).
 */
import { boundPartner, extractNumbers, hiddenNumbers, fmtNumber, intervalOf, jsonLeaves, leafAt, writtenMatches, type Interval, type JsonLeaf, type TextNumber } from './ask-numbers.js';

export interface RetellCheck { ok: boolean; text: string; problems: string[] }

const PH = /\{\{\s*s(\d+)\s*:\s*([^}\s]+)\s*\}\}/gu;

export function fmtInterval(iv: Interval): string {
  return 'pm' in iv ? `± ${fmtNumber(iv.pm)}${iv.se ? ' (ст. ошибка)' : ''}` : `(интервал ${fmtNumber(iv.lo)} … ${fmtNumber(iv.hi)})`;
}

/** подставить ссылки: число + его интервал из вывода */
export function renderPlaceholders(text: string, outputs: ReadonlyMap<number, unknown>): { text: string; problems: string[] } {
  const problems: string[] = [];
  const out = text.replace(PH, (whole, k: string, path: string) => {
    const leaf = path.startsWith('result.') ? leafAt(outputs.get(Number(k)), path) : null; // только результат, не meta (версии, R, сид)
    if (leaf === null) { problems.push(`ссылка ${whole}: в выводе шага ${k} по этому пути числа нет`); return whole; }
    const iv = intervalOf(leaf);
    return fmtNumber(leaf.value) + (iv ? ' ' + fmtInterval(iv) : '');
  });
  if (/\{\s*\{|\}\s*\}/.test(out) && problems.length === 0) problems.push('в тексте остались нераспознанные / битые ссылки {{…}}');
  return { text: out, problems };
}

interface Pool { nums: JsonLeaf[]; textNums: TextNumber[]; idents: Set<string> }

/**
 * Пул сверки — только `result` конвертов (не `meta`: версии движка/контракта, R, сид — не выводы).
 * `idents` — слова с цифрами из текстов и ключей вывода (`mech3`, `L005`): их цифры в пересказе — имя, не число.
 */
function poolOf(outputs: ReadonlyMap<number, unknown>): Pool {
  const nums: JsonLeaf[] = [];
  const textNums: TextNumber[] = [];
  const idents = new Set<string>();
  const addIdents = (t: string): void => { for (const w of t.match(/[\p{L}\p{N}_-]*\p{L}[\p{L}\p{N}_-]*\p{N}[\p{L}\p{N}_]*|[\p{N}]+[A-Za-z_][\p{L}\p{N}_]*/gu) ?? []) idents.add(w); };
  for (const doc of outputs.values()) {
    const res = doc !== null && typeof doc === 'object' ? (doc as Record<string, unknown>)['result'] : undefined;
    if (res === undefined) continue;
    const l = jsonLeaves(res);
    nums.push(...l.nums);
    for (const t of l.texts) { textNums.push(...extractNumbers(t.text)); addIdents(t.text); }
    for (const x of l.nums) addIdents(x.path);
  }
  return { nums, textNums, idents };
}

const ivPresent = (iv: Interval, tokens: readonly TextNumber[]): boolean => 'pm' in iv
  ? tokens.some((t) => writtenMatches(t, iv.pm))
  : tokens.some((t) => writtenMatches(t, iv.lo)) && tokens.some((t) => writtenMatches(t, iv.hi));

/** проверить готовый (с подставленными ссылками) текст против вывода */
export function checkRetellText(text: string, outputs: ReadonlyMap<number, unknown>): string[] {
  const pool = poolOf(outputs);
  const problems: string[] = hiddenNumbers(text).map((w) => `«${w}» — число словом или не-ASCII цифрой: сверить с выводом нельзя (LLM посчитала или подставила)`);
  const tokens = extractNumbers(text, { strict: true, idents: pool.idents });
  for (const t of tokens) {
    const leaves = pool.nums.filter((l) => writtenMatches(t, l.value));
    const inText = pool.textNums.some((x) => writtenMatches(t, x.value));
    if (leaves.length === 0 && !inText) { problems.push(`число «${t.raw}» — его нет в выводе команд (выдумано или посчитано LLM)`); continue; }
    // лист с интервалом / граница: засчитан, если его интервал (парная граница) тоже в тексте
    const ivLeaves = leaves.filter((l) => boundPartner(l) !== null || intervalOf(l) !== null);
    const ivOk = ivLeaves.some((l) => {
      const partner = boundPartner(l);
      return partner !== null ? tokens.some((x) => x !== t && writtenMatches(x, partner)) : ivPresent(intervalOf(l)!, tokens);
    });
    if (ivOk) continue;
    // число из готового текста вывода («6 в пути») принимается, если числа с интервалом с ТОЧНО этим значением нет:
    // точное совпадение с листом-интервалом (headline «−2,08 (−3,1…−1,0)») → интервал обязателен
    const exactIv = ivLeaves.some((l) => Math.abs(l.value - t.value) <= 1e-9 * Math.max(1, Math.abs(l.value)));
    if (inText && !exactIv) continue;
    if (ivLeaves.length === 0) continue; // совпало только с простыми листами / текстом вывода
    // совпало с числом, у которого есть интервал, — без интервала засчитать можно, только если в выводе есть ТОЧНО это
    // число без интервала (не округление: «2» ≠ 2.08, и не строка текста — там интервал мог быть рядом и потерян)
    const exactPlain = leaves.some((l) => !ivLeaves.includes(l) && Math.abs(l.value - t.value) <= 1e-9 * Math.max(1, Math.abs(l.value)) && (t.signed || l.value >= 0));
    if (exactPlain) continue;
    const l = ivLeaves.find((x) => intervalOf(x) !== null) ?? ivLeaves[0]!;
    const iv = intervalOf(l);
    problems.push(`число «${t.raw}» (${l.path}) в выводе ${iv ? `с интервалом ${fmtInterval(iv)}` : `— граница интервала, без пары`} — в пересказе интервал потерян`);
  }
  return problems;
}

/** ответ LLM → проверенный пересказ */
export function checkRetell(llmText: string, outputs: ReadonlyMap<number, unknown>): RetellCheck {
  let body = llmText.trim();
  try {
    const j = JSON.parse(body) as unknown;
    if (j !== null && typeof j === 'object' && typeof (j as Record<string, unknown>)['text'] === 'string') body = (j as Record<string, string>)['text']!;
  } catch { /* просто текст */ }
  if (body === '') return { ok: false, text: '', problems: ['пустой пересказ'] };
  const r = renderPlaceholders(body, outputs);
  const problems = [...r.problems, ...checkRetellText(r.text, outputs)];
  return { ok: problems.length === 0, text: r.text, problems };
}

/** сводка кодом — когда пересказ отклонён или LLM недоступна: статусы и главные строки вывода, числа — с интервалами */
export function fallbackSummary(steps: ReadonlyArray<{ n: number; cmd: string }>, outputs: ReadonlyMap<number, unknown>): string {
  const lines: string[] = [];
  for (const s of steps) {
    const doc = outputs.get(s.n) as Record<string, unknown> | undefined;
    if (doc === undefined) { lines.push(`Шаг ${s.n} (${s.cmd}): не выполнен.`); continue; }
    lines.push(`Шаг ${s.n} (${s.cmd}): ${String(doc['status'])}.`);
    for (const e of (doc['errors'] as Array<{ text?: string }> | undefined) ?? []) if (typeof e.text === 'string') lines.push(`  ⛔ ${e.text}`);
    const res = doc['result'] as Record<string, unknown> | undefined;
    if (res === undefined) continue;
    if (Array.isArray(res['headline'])) {
      for (const h of res['headline'] as Array<Record<string, unknown>>) if (typeof h['label'] === 'string' && typeof h['value'] === 'string') lines.push(`  ${h['label']}: ${h['value']}${typeof h['note'] === 'string' ? ` (${h['note']})` : ''}`);
    }
    if (Array.isArray(res['rows'])) {
      (res['rows'] as Array<Record<string, unknown>>).forEach((row, i) => {
        const leaf = leafAt(doc, `result.rows[${i}].diff`);
        if (leaf === null) return;
        const iv = intervalOf(leaf);
        lines.push(`  ${String(row['file'] ?? row['id'])}: разница ${fmtNumber(leaf.value)}${iv ? ' ' + fmtInterval(iv) : ''}${typeof row['verdict'] === 'string' ? `, вердикт ${row['verdict']}` : ''}`);
      });
    }
    const rob = res['robustness'] as Record<string, unknown> | undefined;
    if (rob && typeof rob['headline'] === 'string') lines.push(`  Устойчивость: ${rob['headline']}`);
  }
  return lines.join('\n');
}
