import { readFile } from 'node:fs/promises';
import { parseConfig, type ParseConfigResult } from '../core/index.js';

export type ConfigFile =
  /** There is no file at that path. */
  | { kind: 'missing' }
  /** The file exists but could not be read (a folder, no permission...). */
  | { kind: 'unreadable'; message: string }
  /** The file was read; `result` says whether it is a valid configuration. */
  | { kind: 'read'; result: ParseConfigResult };

/** Reads and parses a `.ai-guard.yml`. */
export async function loadConfigFile(filePath: string): Promise<ConfigFile> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
    return { kind: 'unreadable', message: error instanceof Error ? error.message : String(error) };
  }
  return { kind: 'read', result: parseConfig(text) };
}
