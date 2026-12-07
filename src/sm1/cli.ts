import { analyzeStory } from './analyze';
import { loadConfig, sm1EnvSources } from './config';
import { InputError, resolveStoryInput, STORY_ENV } from './input';
import { generateForStory, type PipelineCommand } from './pipeline';
import { ExecutableNotFoundError } from './runtime/executable';
import { SkillError } from './prompt';

const USAGE = [
  'Usage (Windows PowerShell uses npm.cmd; elsewhere npm):',
  '  npm.cmd run sm1:analyze  -- <story-id-or-url>   requirement analysis only',
  '  npm.cmd run sm1:generate -- <story-id-or-url>   fresh analysis + test design + independent review',
  '  npm.cmd run sm1          -- <story-id-or-url>   all implemented stages, full analysis report',
  `  Without a story argument, ${STORY_ENV} (environment or .env) is used.`,
].join('\n');

const EXIT = { complete: 0, failed: 1, invalid: 2, incomplete: 3, usage: 64 } as const;
const COMMANDS = ['analyze', 'generate', 'sm1'] as const;
type Command = (typeof COMMANDS)[number];

const FALLBACK: Record<Command, string> = {
  analyze: '/sm1-analyze',
  generate: '/sm1-analyze then /sm1-generate',
  sm1: '/sm1-analyze then /sm1-generate',
};

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!COMMANDS.includes(command as Command)) {
    process.stderr.write(`Unknown or missing command "${command ?? ''}".\n${USAGE}\n`);
    return EXIT.usage;
  }
  const cmd = command as Command;
  let input;
  let config;
  try {
    config = loadConfig(sm1EnvSources());
    input = resolveStoryInput(rest, config.target);
  } catch (error) {
    if (!(error instanceof InputError) && !(error instanceof Error)) throw error;
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return EXIT.usage;
  }

  const what = cmd === 'analyze' ? 'analysis' : 'analysis, test design and independent review';
  process.stdout.write(`SM1 ${cmd}: story ${input.storyId}${input.source === 'env' ? ` (from ${STORY_ENV})` : ''} (read-only; nothing is uploaded or executed). Running ${what} in headless Claude sessions; this can take several minutes...\n`);
  try {
    const result = cmd === 'analyze'
      ? await analyzeStory(input, config)
      : await generateForStory(input, config, cmd as PipelineCommand);
    process.stdout.write(`\n${result.report}`);
    const reasons = 'statusReasons' in result && result.statusReasons.length ? ` (${result.statusReasons.join('; ')})` : '';
    process.stdout.write(`\nResult: ${result.status.toUpperCase()}${reasons}${result.artifactDir ? ` | artifacts: ${result.artifactDir}` : ''}\n`);
    return EXIT[result.status];
  } catch (error) {
    if (error instanceof ExecutableNotFoundError || error instanceof SkillError) {
      process.stderr.write(`${error.message}\nInterim fallback: run ${FALLBACK[cmd]} ${input.storyId} in Claude Code (VS Code).\n`);
      return EXIT.failed;
    }
    throw error;
  }
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (error: unknown) => {
    process.stderr.write(`Unexpected error: ${(error as Error)?.stack ?? String(error)}\n`);
    process.exitCode = 1;
  },
);
