// Makes the chromebridge skill visible to every Claude account on this Mac by linking it into each config folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL = fileURLToPath(new URL('../skills/chromebridge', import.meta.url));

export function configDirs(home = os.homedir()) {
  const subdirs = d => { try { return fs.readdirSync(d).map(n => path.join(d, n)); } catch { return []; } };
  const candidates = [...subdirs(home).filter(p => /^\.claude(-.+)?$/.test(path.basename(p)) && path.basename(p) !== '.claude-accounts'), ...subdirs(path.join(home, '.claude-accounts'))];
  // A folder in use has a settings or sign-in file; retired ones (~/.claude-old) don't.
  return candidates.filter(d => ['settings.json', '.claude.json'].some(f => fs.existsSync(path.join(d, f))));
}

export function linkSkill(home) {
  return configDirs(home).map(dir => {
    const link = path.join(dir, 'skills', 'chromebridge');
    try {
      const st = fs.lstatSync(link, { throwIfNoEntry: false });
      if (st && !st.isSymbolicLink()) return { dir, status: 'skipped: a real folder is already there' };
      if (st && fs.readlinkSync(link) === SKILL) return { dir, status: 'ok' };
      if (st) fs.unlinkSync(link);
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(SKILL, link);
      return { dir, status: 'linked' };
    } catch (e) { return { dir, status: 'failed: ' + e.message }; }
  });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) for (const r of linkSkill()) console.log(r.status.padEnd(8), r.dir);
