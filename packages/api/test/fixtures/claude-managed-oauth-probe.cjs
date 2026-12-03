const args = process.argv.slice(2);
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  console.log(
    JSON.stringify({
      correctAccount: process.env.CLAUDE_CODE_OAUTH_TOKEN === 'sk-ant-oat01-local_fixture_only',
      gateway: process.env.ANTHROPIC_BASE_URL || process.env.ANTHROPIC_API_KEY || null,
      noTools: args[args.indexOf('--tools') + 1] === '',
      privateEvent: process.env.CLAUDE_CODE_OAUTH_TOKEN,
      id: args[args.indexOf(args.includes('--resume') ? '--resume' : '--session-id') + 1],
    }),
  );
  if (prompt === 'wait for cancellation') setTimeout(() => console.log('{"completedWithoutCancellation":true}'), 1500);
});
