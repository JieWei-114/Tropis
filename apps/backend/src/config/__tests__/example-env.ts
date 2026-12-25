import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

/**
 * Import first in a test that builds a whole role: its settings are then those
 * of .env.example, and not of whatever .env this machine has, or lacks.
 */
const example = parseEnv(
  readFileSync(join(__dirname, '../../../.env.example'), 'utf8'),
);
delete example.NODE_ENV; // stays `test`
Object.assign(process.env, example);
