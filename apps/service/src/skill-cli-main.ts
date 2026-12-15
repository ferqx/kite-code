import { reason, runSkillCli } from './skill-cli';

try {
  const result = await runSkillCli(process.argv.slice(2));
  console.log(JSON.stringify(result));
  if (['partial', 'failed', 'selection-required'].includes(result.status)) process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify({ status: 'failed', reason: reason(error) }));
  process.exitCode = 1;
}
