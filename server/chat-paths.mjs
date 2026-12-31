import { homedir } from 'node:os';
import { join } from 'node:path';

export const runDir = process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'cocell') :
  join(homedir(), '.cocell', 'run');
