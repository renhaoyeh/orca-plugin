import { homedir } from 'node:os';
import { join } from 'node:path';

export function defaultExportHome(): string {
  return process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'Orca', 'Adobe XD')
    : join(homedir(), '.local', 'share', 'orca', 'adobe-xd');
}
