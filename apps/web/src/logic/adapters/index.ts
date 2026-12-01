/**
 * The adapters `ops connect` can run: built-in ones (step 0: a chat export, a table) and the repository examples
 * (adapters/<name>/). An adapter of one's own stack is written by the user's agent to the same contract and handed to
 * connect as ready files (adapter "files"): connect checks it the same way.
 */
import { csvTable, telegramJson, whatsappTxt } from './builtin.js';
import type { Adapter } from './common.js';
import { amocrm } from '../../../../../adapters/amocrm/adapter.js';
import { inventory } from '../../../../../adapters/inventory/adapter.js';

export const ADAPTERS: Readonly<Record<string, Adapter>> = {
  telegram_json: telegramJson,
  whatsapp_txt: whatsappTxt,
  csv: csvTable,
  amocrm,
  inventory,
};
