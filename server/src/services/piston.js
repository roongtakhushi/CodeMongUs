import vm from 'vm';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { writeFile, unlink } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomBytes } from 'crypto';

const execFileAsync = promisify(execFile);

let cachedPythonCmd = null;

async function resolvePythonCmd() {
  if (cachedPythonCmd) return cachedPythonCmd;
  for (const cmd of ['python3', 'python']) {
    try {
      await execFileAsync(cmd, ['--version'], { timeout: 2000 });
      cachedPythonCmd = cmd;
      return cmd;
    } catch {
      // try next candidate
    }
  }
  return 'python';
}

/**
 * Execute a single test snippet locally in an isolated sandbox/process.
 * Zero dependency on any external/online compiler.
 * Returns { stdout, stderr }.
 */
async function executeLocally(fullCode, language) {
  if (language === 'javascript') {
    const logs = [];
    const formatArg = (arg) => {
      if (typeof arg === 'string') return arg;
      if (arg === undefined) return 'undefined';
      if (arg === null) return 'null';
      try {
        return typeof arg === 'object' ? JSON.stringify(arg) : String(arg);
      } catch {
        return String(arg);
      }
    };
    const sandbox = {
      console: {
        log: (...args) => logs.push(args.map(formatArg).join(' ')),
        error: (...args) => logs.push(args.map(formatArg).join(' ')),
        warn: (...args) => logs.push(args.map(formatArg).join(' ')),
      },
      JSON,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Map,
      Set,
      RegExp,
      Date,
      parseInt,
      parseFloat,
      isNaN,
      isFinite,
    };
    try {
      vm.runInNewContext(fullCode, sandbox, { timeout: 3000 });
      return { stdout: logs.join('\n'), stderr: '' };
    } catch (err) {
      return { stdout: logs.join('\n'), stderr: err.message || String(err) };
    }
  }

  if (language === 'python') {
    try {
      const pyCmd = await resolvePythonCmd();
      const { stdout, stderr } = await execFileAsync(pyCmd, ['-c', fullCode], { timeout: 5000 });
      return { stdout: stdout || '', stderr: stderr || '' };
    } catch (err) {
      return { stdout: err.stdout || '', stderr: err.stderr || err.message };
    }
  }

  if (language === 'cpp') {
    const id = randomBytes(6).toString('hex');
    const srcPath = join(tmpdir(), `codemongus_${id}.cpp`);
    const binPath = join(tmpdir(), `codemongus_${id}${process.platform === 'win32' ? '.exe' : ''}`);
    const hasMain = /\bint\s+main\s*\(/.test(fullCode);
    const cppSource = hasMain ? fullCode : `#include <iostream>\n#include <vector>\n#include <string>\nusing namespace std;\n${fullCode}`;
    try {
      await writeFile(srcPath, cppSource, 'utf8');
      await execFileAsync('g++', ['-std=c++17', srcPath, '-o', binPath], { timeout: 10000 });
      const { stdout, stderr } = await execFileAsync(binPath, [], { timeout: 5000 });
      return { stdout: stdout || '', stderr: stderr || '' };
    } catch (err) {
      return { stdout: err.stdout || '', stderr: err.stderr || err.message };
    } finally {
      await unlink(srcPath).catch(() => {});
      await unlink(binPath).catch(() => {});
    }
  }

  return { stdout: '', stderr: `Local execution not supported for ${language}` };
}

/**
 * Execute code locally against test cases.
 * Returns { allPassed, passed, total, results: [{ input, expected, actual, passed, visible }] }
 */
export async function executeCode(code, testCases, language = 'javascript') {
  const results = [];
  let passed = 0;

  for (const tc of testCases) {
    const fullCode = buildTestRunner(code, tc.input, language);
    const local = await executeLocally(fullCode, language);
    const actual = (local.stdout || '').trim();
    const error = (local.stderr || '').trim();
    const testPassed = !error && actual === String(tc.expected);

    if (testPassed) passed++;
    results.push({
      input: tc.input,
      expected: String(tc.expected),
      actual: error || actual,
      passed: testPassed,
      visible: tc.visible !== false,
    });
  }

  return {
    allPassed: passed === testCases.length,
    passed,
    total: testCases.length,
    results,
  };
}

function buildTestRunner(code, testInput, language) {
  if (language === 'python') {
    return `${code}\nprint(${testInput})`;
  }
  if (language === 'cpp') {
    return `${code}\nint main() { ${testInput} return 0; }`;
  }
  // JavaScript / TypeScript
  return `${code}\nconsole.log(${testInput});`;
}

/**
 * Check locally available runtimes (Node VM, Python, g++).
 */
export async function checkPistonHealth() {
  const available = ['javascript'];
  try {
    const pyCmd = await resolvePythonCmd();
    await execFileAsync(pyCmd, ['--version'], { timeout: 2000 });
    available.push('python');
  } catch { /* python unavailable */ }
  try {
    await execFileAsync('g++', ['--version'], { timeout: 2000 });
    available.push('cpp');
  } catch { /* g++ unavailable */ }
  return { ok: true, runtimes: available.length, local: true, languages: available };
}
