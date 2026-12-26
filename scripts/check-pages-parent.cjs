const { spawnSync } = require('node:child_process');
// gh-pages fetches again before committing. Reject a changed parent rather
// than silently overwriting a competing release. Its final push is fast-forward only.
module.exports = ({ cwd }) => {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, encoding: 'utf8' });
  if (![0, 1].includes(result.status) || result.stdout.trim() !== process.env.COINY_EXPECTED_PAGES_PARENT)
    throw Error('Pages changed during staging; restart release validation');
};
