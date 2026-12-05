const { spawn } = require('child_process');
const path = require('path');

const electronPath = require('electron');
const args = [__dirname];
// Chromium's Windows sandbox cannot spawn GPU/utility processes from a UNC share path
if (electronPath.startsWith('\\\\')) {
  args.unshift('--no-sandbox');
}

const child = spawn(electronPath, args, {
  stdio: 'inherit',
  windowsHide: false,
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
