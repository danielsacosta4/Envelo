'use strict';

// Runs one Actual import in its own process. importActualZip (actual-import.js)
// starts it with a JSON job in argv[2], limits its time and memory, and kills
// it when either runs out. It prints the result JSON and exits 0, or prints
// { error, friendly } and exits with code 3.

const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const { runJob } = require('./actual-import.js');

const job = JSON.parse(process.argv[2]);

// If the machine runs out of memory, Linux should stop this process rather
// than the server (a small container may have less than the import's limit).
try { fs.writeFileSync('/proc/self/oom_score_adj', '1000'); } catch { /* not Linux */ }

// If the server stops mid-import, nobody kills this process, so it ends itself
// (and any sqlite3 it started) a little after the time limit. A thread does it
// because the main thread may be stuck inside SQLite's C code.
const target = job.group ? -process.pid : process.pid;
new Worker(`setTimeout(() => process.kill(${target}, 'SIGKILL'), ${Number(job.timeoutMs) + 5000});`, { eval: true }).unref();

const { code, data } = runJob(job);
process.stdout.write(data, () => process.exit(code));
