/**
 * ABOUTME: Terminal prompts for interactive setup wizard.
 * Uses Node.js readline for cross-platform terminal input.
 * Provides styled prompts for text, select, boolean, and path inputs.
 * Uses /dev/tty for input to work in SSH, tmux, and piped environments.
 */

import * as fs from 'node:fs';
import * as readline from 'node:readline';
import type { AnySetupQuestion } from './types.js';

/**
 * ANSI color codes for styled output
 */
const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
} as const;

/**
 * Cached TTY file descriptor. We open /dev/tty once and reuse it.
 * This is necessary because /dev/tty is the controlling terminal,
 * which works even when stdin is redirected (pipes, files, etc.)
 */
let ttyFd: number | null = null;
let ttyInputStream: fs.ReadStream | null = null;

/**
 * Get or create the TTY input stream.
 * Uses /dev/tty which represents the controlling terminal.
 * This works in SSH sessions, tmux, and even when stdin is piped.
 * Throws NonInteractiveEnvironmentError if no terminal is available.
 */
function getTtyInputStream(): fs.ReadStream {
  if (ttyInputStream && !ttyInputStream.destroyed) {
    return ttyInputStream;
  }

  // First, try to open /dev/tty synchronously to check if we have a terminal
  // This catches the error immediately rather than asynchronously
  if (ttyFd === null) {
    try {
      ttyFd = fs.openSync('/dev/tty', 'r');
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      // ENOENT: /dev/tty doesn't exist (Windows without proper terminal)
      // ENXIO: No such device (no controlling terminal)
      // EPERM: Permission denied (sandboxed environment)
      // EACCES: Access denied
      if (['ENOENT', 'ENXIO', 'EPERM', 'EACCES'].includes(error.code ?? '')) {
        throw new NonInteractiveEnvironmentError();
      }
      throw err;
    }
  }

  // Create a read stream from the file descriptor
  ttyInputStream = fs.createReadStream('', {
    fd: ttyFd,
    encoding: 'utf8',
    autoClose: false, // Don't close the fd when stream ends
  });

  return ttyInputStream;
}

/**
 * Close the TTY input stream when done with all prompts.
 * Should be called after the setup wizard completes.
 */
export function closeTtyInputStream(): void {
  if (ttyInputStream && !ttyInputStream.destroyed) {
    ttyInputStream.destroy();
    ttyInputStream = null;
  }
  if (ttyFd !== null) {
    try {
      fs.closeSync(ttyFd);
    } catch {
      // Ignore errors when closing
    }
    ttyFd = null;
  }
}

/**
 * Error thrown when stdin is not available for interactive input
 */
export class NonInteractiveEnvironmentError extends Error {
  constructor() {
    super(
      'Interactive input is not available in this environment.\n' +
        'Please run the setup wizard directly in a terminal:\n\n' +
        '    npx ralph-tui\n\n' +
        'Or create a configuration file manually at .ralph-tui/config.toml'
    );
    this.name = 'NonInteractiveEnvironmentError';
  }
}

/**
 * Format a prompt message with styling
 */
function formatPrompt(prompt: string, required: boolean): string {
  const req = required ? `${colors.yellow}*${colors.reset}` : '';
  return `${colors.cyan}?${colors.reset} ${colors.bold}${prompt}${colors.reset}${req} `;
}

/**
 * Format help text
 */
function formatHelp(help?: string): string {
  if (!help) return '';
  return `  ${colors.dim}${help}${colors.reset}\n`;
}

/**
 * Create a readline interface for prompting.
 * Uses /dev/tty for input which works in SSH, tmux, and piped scenarios.
 * Throws NonInteractiveEnvironmentError if no terminal is available.
 */
function createReadline(): readline.Interface {
  // Get the TTY input stream - throws if no terminal available
  const ttyInput = getTtyInputStream();

  const rl = readline.createInterface({
    input: ttyInput,
    output: process.stdout,
    terminal: true, // /dev/tty is always a terminal
  });

  // Handle errors on the readline interface
  rl.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPERM' || err.code === 'ENXIO') {
      throw new NonInteractiveEnvironmentError();
    }
    throw err;
  });

  // Handle errors on the TTY input stream
  ttyInput.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPERM' || err.code === 'ENXIO') {
      throw new NonInteractiveEnvironmentError();
    }
  });

  return rl;
}

/**
 * Wrapper to execute readline question with error handling
 */
function askQuestion(
  rl: readline.Interface,
  prompt: string
): Promise<string> {
  return new Promise((resolve, reject) => {
    // Set up error handler before asking
    const handleError = (err: NodeJS.ErrnoException) => {
      rl.close();
      if (err.code === 'EPERM' || err.code === 'ENXIO') {
        reject(new NonInteractiveEnvironmentError());
      } else {
        reject(err);
      }
    };

    rl.once('error', handleError);

    try {
      rl.question(prompt, (answer) => {
        rl.removeListener('error', handleError);
        resolve(answer);
      });
    } catch (err) {
      handleError(err as NodeJS.ErrnoException);
    }
  });
}

/**
 * Prompt for a text input
 */
export async function promptText(
  prompt: string,
  options: {
    default?: string;
    required?: boolean;
    pattern?: string;
    help?: string;
  } = {}
): Promise<string> {
  const rl = createReadline();
  const defaultStr = options.default ? ` ${colors.dim}(${options.default})${colors.reset}` : '';

  if (options.help) {
    console.log(formatHelp(options.help));
  }

  const answer = await askQuestion(
    rl,
    formatPrompt(prompt, options.required ?? false) + defaultStr + ' '
  );
  rl.close();

  const value = answer.trim() || options.default || '';

  // Validate pattern if provided
  if (options.pattern && value) {
    const regex = new RegExp(options.pattern);
    if (!regex.test(value)) {
      console.log(`${colors.yellow}Invalid format. Please try again.${colors.reset}`);
      return promptText(prompt, options);
    }
  }

  // Check required
  if (options.required && !value) {
    console.log(`${colors.yellow}This field is required.${colors.reset}`);
    return promptText(prompt, options);
  }

  return value;
}

/**
 * Prompt for a boolean (yes/no) input
 */
export async function promptBoolean(
  prompt: string,
  options: {
    default?: boolean;
    help?: string;
  } = {}
): Promise<boolean> {
  const rl = createReadline();
  const defaultStr = options.default !== undefined
    ? ` ${colors.dim}(${options.default ? 'Y/n' : 'y/N'})${colors.reset}`
    : ` ${colors.dim}(y/n)${colors.reset}`;

  if (options.help) {
    console.log(formatHelp(options.help));
  }

  const answer = await askQuestion(
    rl,
    formatPrompt(prompt, false) + defaultStr + ' '
  );
  rl.close();

  const value = answer.trim().toLowerCase();

  if (!value && options.default !== undefined) {
    return options.default;
  }

  if (value === 'y' || value === 'yes') {
    return true;
  }

  if (value === 'n' || value === 'no') {
    return false;
  }

  // Invalid input, try again
  console.log(`${colors.yellow}Please enter 'y' or 'n'.${colors.reset}`);
  return promptBoolean(prompt, options);
}

/**
 * Prompt for selecting from a list of options
 */
export async function promptSelect<T extends string = string>(
  prompt: string,
  choices: Array<{ value: T; label: string; description?: string }>,
  options: {
    default?: T;
    help?: string;
  } = {}
): Promise<T> {
  const rl = createReadline();

  if (options.help) {
    console.log(formatHelp(options.help));
  }

  console.log(formatPrompt(prompt, true));
  console.log();

  // Show numbered choices
  choices.forEach((choice, index) => {
    const isDefault = choice.value === options.default;
    const prefix = isDefault ? `${colors.green}>` : ' ';
    const num = `${colors.cyan}${index + 1}${colors.reset}`;
    const label = isDefault
      ? `${colors.bold}${choice.label}${colors.reset}`
      : choice.label;
    const desc = choice.description
      ? ` ${colors.dim}${choice.description}${colors.reset}`
      : '';

    console.log(`  ${prefix} ${num}) ${label}${desc}`);
  });

  console.log();
  const defaultHint = options.default
    ? ` ${colors.dim}(default: ${choices.find(c => c.value === options.default)?.label})${colors.reset}`
    : '';

  const answer = await askQuestion(
    rl,
    `  Enter number (1-${choices.length})${defaultHint}: `
  );
  rl.close();

  const value = answer.trim();

  // Use default if no input
  if (!value && options.default) {
    return options.default;
  }

  // Parse number
  const num = parseInt(value, 10);
  if (isNaN(num) || num < 1 || num > choices.length) {
    console.log(`${colors.yellow}Please enter a number between 1 and ${choices.length}.${colors.reset}`);
    return promptSelect(prompt, choices, options);
  }

  return choices[num - 1]!.value;
}

/**
 * Prompt for a path input (with validation)
 */
export async function promptPath(
  prompt: string,
  options: {
    default?: string;
    required?: boolean;
    help?: string;
  } = {}
): Promise<string> {
  // Path input is essentially text input with different semantics
  return promptText(prompt, {
    ...options,
    help: options.help || 'Enter a file or directory path',
  });
}

/**
 * Prompt for a number input
 */
export async function promptNumber(
  prompt: string,
  options: {
    default?: number;
    min?: number;
    max?: number;
    required?: boolean;
    help?: string;
  } = {}
): Promise<number> {
  const rl = createReadline();
  const defaultStr = options.default !== undefined
    ? ` ${colors.dim}(${options.default})${colors.reset}`
    : '';

  if (options.help) {
    console.log(formatHelp(options.help));
  }

  const answer = await askQuestion(
    rl,
    formatPrompt(prompt, options.required ?? false) + defaultStr + ' '
  );
  rl.close();

  const value = answer.trim();

  // Use default if no input
  if (!value && options.default !== undefined) {
    return options.default;
  }

  // Parse number
  const num = parseInt(value, 10);
  if (isNaN(num)) {
    console.log(`${colors.yellow}Please enter a valid number.${colors.reset}`);
    return promptNumber(prompt, options);
  }

  // Validate range
  if (options.min !== undefined && num < options.min) {
    console.log(`${colors.yellow}Value must be at least ${options.min}.${colors.reset}`);
    return promptNumber(prompt, options);
  }

  if (options.max !== undefined && num > options.max) {
    console.log(`${colors.yellow}Value must be at most ${options.max}.${colors.reset}`);
    return promptNumber(prompt, options);
  }

  return num;
}

/**
 * Prompt based on a question definition
 */
export async function promptQuestion(question: AnySetupQuestion): Promise<unknown> {
  switch (question.type) {
    case 'text':
    case 'password':
      return promptText(question.prompt, {
        default: typeof question.default === 'string' ? question.default : undefined,
        required: question.required,
        pattern: question.pattern,
        help: question.help,
      });

    case 'boolean':
      return promptBoolean(question.prompt, {
        default: typeof question.default === 'boolean' ? question.default : undefined,
        help: question.help,
      });

    case 'select':
      if (!question.choices || question.choices.length === 0) {
        throw new Error(`Select question '${question.id}' has no choices`);
      }
      return promptSelect(question.prompt, question.choices, {
        default: typeof question.default === 'string' ? question.default : undefined,
        help: question.help,
      });

    case 'multiselect':
      // For multiselect, use select for now (single choice)
      // Full multiselect would require more complex UI
      if (!question.choices || question.choices.length === 0) {
        throw new Error(`Multiselect question '${question.id}' has no choices`);
      }
      const selected = await promptSelect(question.prompt, question.choices, {
        default: Array.isArray(question.default) ? question.default[0] : undefined,
        help: question.help,
      });
      return [selected];

    case 'path':
      return promptPath(question.prompt, {
        default: typeof question.default === 'string' ? question.default : undefined,
        required: question.required,
        help: question.help,
      });

    default: {
      // Fallback to text for unknown types
      // Use type assertion to handle exhaustive checks
      const unknownQuestion = question as AnySetupQuestion;
      return promptText(unknownQuestion.prompt, {
        required: unknownQuestion.required,
        help: unknownQuestion.help,
      });
    }
  }
}

/**
 * Print a section header
 */
export function printSection(title: string): void {
  console.log();
  console.log(`${colors.magenta}━━━ ${colors.bold}${title}${colors.reset}${colors.magenta} ${'━'.repeat(50 - title.length)}${colors.reset}`);
  console.log();
}

/**
 * Print a success message
 */
export function printSuccess(message: string): void {
  console.log(`${colors.green}✓${colors.reset} ${message}`);
}

/**
 * Print an error message
 */
export function printError(message: string): void {
  console.log(`${colors.yellow}✗${colors.reset} ${message}`);
}

/**
 * Print an info message
 */
export function printInfo(message: string): void {
  console.log(`${colors.blue}ℹ${colors.reset} ${message}`);
}
