/**
 * @test-kind unit
 * Real:   scripts/built-files.sh, git, a bare repository, the three build workflows, the deploy tool's package files, the shell of the step that compares with main
 * Faked:  nothing
 * Proves: a folder that is not the built one, and a branch that does not exist, stop the deploy job before the step with the
 *         token; that job installs the deploy tool from a lockfile that names every package with its hash, and nothing else
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve('../..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('built-files.sh', () => {
  let dir: string;
  let folder: string;
  let url: string;

  const put = (name: string, content: string) => {
    mkdirSync(join(folder, name, '..'), { recursive: true });
    writeFileSync(join(folder, name), content);
  };
  const run = (...args: string[]) => {
    const r = spawnSync('bash', [join(ROOT, 'scripts/built-files.sh'), ...args], { encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  const digest = () => run('digest', folder).out.trim();
  const check = (expected: string, branch = 'stage_prod') => run('check', folder, expected, url, branch);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'built-files-'));
    const bare = join(dir, 'artifact.git');
    execFileSync('git', ['init', '--quiet', '--bare', bare]);
    execFileSync('git', ['-C', bare, 'fast-import', '--quiet'], { input: 'commit refs/heads/stage_prod\ncommitter x <x@example.org> 0 +0000\ndata 0\n' });
    url = `file://${bare}`;
  });
  afterAll(() => rmSync(dir, { recursive: true }));

  beforeEach(() => {
    folder = mkdtempSync(join(dir, 'dist-'));
    put('main.js', 'new');
    put('modules/.hidden', 'x');
  });

  it('the built folder, for a branch that exists, passes', () => {
    const built = digest();
    expect(built).toMatch(/^[0-9a-f]{64}$/);
    expect(check(built)).toEqual({ status: 0, out: expect.stringMatching(/^[0-9a-f]{40}\trefs\/heads\/stage_prod\n$/) });
  });

  it.each<[string, () => void]>([
    ['a changed file', () => put('main.js', 'other')],
    ['an added file', () => put('more.js', '')],
    ['a changed hidden file', () => put('modules/.hidden', 'y')],
    ['a missing file', () => rmSync(join(folder, 'main.js'))],
    ['a renamed file', () => { rmSync(join(folder, 'main.js')); put('main2.js', 'new'); }],
  ])('%s is refused', (_what, change) => {
    const built = digest();
    change();
    expect(check(built)).toEqual({ status: 1, out: expect.stringContaining('the folder is not the one that was built') });
  });

  it.each<[string, () => void, string]>([
    ['a symlink', () => symlinkSync('/etc/hosts', join(folder, 'hosts')), 'only files and folders can be deployed, not: ./hosts'],
    ['a .git', () => put('.git/config', ''), 'contains a .git'],
    ['no file at all', () => { rmSync(folder, { recursive: true }); mkdirSync(folder); }, 'is empty'],
    ['no folder', () => rmSync(folder, { recursive: true }), 'is no folder'],
  ])('%s has no digest and is refused, also when none is expected', (_what, change, message) => {
    change();
    expect(run('digest', folder)).toEqual({ status: 1, out: expect.stringContaining(message) });
    expect(check('')).toEqual({ status: 1, out: expect.stringContaining(message) });
  });

  it('a missing digest is refused', () => {
    expect(check('')).toEqual({ status: 1, out: expect.stringContaining('the folder is not the one that was built') });
  });

  it('a branch that does not exist is refused: the deploy tool would create it', () => {
    expect(check(digest(), 'stage_prdo')).toEqual({ status: 1, out: expect.stringContaining('cannot find the branch stage_prdo') });
  });
});

/** The jobs of a workflow by name, each with its steps by name. */
function jobsOf(file: string): Record<string, { text: string; steps: string[]; names: string[] }> {
  const jobs = read(`.github/workflows/${file}`).split('\njobs:\n')[1]!;
  return Object.fromEntries(jobs.split(/^(?= {2}\w+:$)/m).filter((text) => /^ {2}\w+:$/m.test(text)).map((text) => {
    const steps = text.split(/^ {4}- /m).slice(1).map((step) => step.replace(/\n(\n| {4}#)[\s\S]*$/, '').trimEnd());
    return [text.match(/^ {2}(\w+):$/m)![1]!, { text, steps, names: steps.map((step) => step.split('\n')[0]!) }];
  }));
}

const TOKEN = 'secrets.GH_TOKEN';
const onMain = "github.ref == 'refs/heads/main'";

describe('the deploy job of', () => {
  it.each([
    {
      file: 'build-backend.yml', repo: 'backend-build', branch: 'stage_prod', folder: 'built', condition: onMain,
      between: ['name: Fetch the built files', 'name: Check that they are the files that were built'],
    },
    {
      // The build job has the condition; without a build there is no deploy.
      file: 'build-cubes-frontend.yml', repo: 'cubes-frontend-build', branch: 'main', folder: 'built', condition: undefined,
      between: ['name: Fetch the built files', 'name: Check that they are the files that were built', 'name: Keep the scripts of the build that is live now'],
    },
    {
      file: 'build-genesis-frontend.yml', repo: 'genesis-frontend-build', branch: 'main', folder: 'apps/genesis-frontend/placeholder', condition: onMain,
      between: ['name: Check the folder and the branch it goes to'],
    },
  ])('$file installs the deploy tool, checks the files, and only then publishes them', ({ file, repo, branch, folder, condition, between }) => {
    const { build, deploy } = jobsOf(file);
    expect(build?.text ?? '').not.toContain(TOKEN);
    expect(deploy!.text.match(/^ {4}if: (.*)$/m)?.[1]).toBe(condition);
    expect(deploy!.text).not.toMatch(/cache|npx/);
    expect(new Set(deploy!.text.match(/secrets\.\w+/g))).toEqual(new Set([TOKEN]));

    const install = deploy!.names.indexOf('name: Install the deploy tool');
    const publish = deploy!.names.findIndex((name) => name.startsWith('name: Deploy '));
    expect(deploy!.names.slice(install + 1, publish)).toEqual(between);
    expect(publish).toBe(deploy!.steps.length - 1);
    expect(deploy!.steps[install]).toMatch(/working-directory: \.github\/deploy-tool\n +run: npm ci --ignore-scripts$/);
    // The step that installs packages, and all before it, have no token.
    expect(deploy!.steps.slice(0, install + 1).join('\n')).not.toMatch(/secrets\.|github\.token/);

    const check = deploy!.steps.find((step) => step.startsWith('name: Check '))!;
    expect(check).toContain(`run: scripts/built-files.sh check ${folder} `);
    expect(check.endsWith(` https://github.com/haushoppe/${repo}.git ${branch}`)).toBe(true);
    expect(deploy!.steps[publish]!.split('run: |\n')[1]!.split('\n').map((line) => line.trim().replace(/ \\$/, ''))).toEqual([
      '.github/deploy-tool/node_modules/.bin/angular-cli-ghpages',
      `--repo=https://github.com/haushoppe/${repo}.git`, `--branch=${branch}`, `--dir=${folder}`,
      '--name="The Buildbot"', '--email=noreply@haushoppe.art',
      // Without these two the tool adds files of its own: a 404.html that is a copy of the start page, and a .nojekyll.
      '--no-notfound', '--no-nojekyll',
    ]);
  });

  it.each([
    ['build-backend.yml', 'backend'],
    ['build-cubes-frontend.yml', 'cubes-frontend'],
  ])('%s gets the folder its build job made, with its digest', (file, app) => {
    const { build, deploy } = jobsOf(file);
    const digest = build!.names.indexOf('name: Digest of the built files');
    expect(build!.steps.slice(digest)).toEqual([
      expect.stringMatching(/id: digest\n[\s\S]*sha256=\$\(\.\.\/\.\.\/scripts\/built-files\.sh digest dist\)\n +echo "sha256=\$sha256" >> "\$GITHUB_OUTPUT"$/),
      expect.stringMatching(new RegExp(`name: ${app}-dist\\n +path: apps/${app}/dist\\n +include-hidden-files: true\\n +if-no-files-found: error`)),
    ]);
    expect(build!.text).toContain('sha256: ${{ steps.digest.outputs.sha256 }}');
    expect(deploy!.text).toMatch(/^ {4}needs: build$/m);
    expect(deploy!.text).toContain(`--name ${app}-dist --dir built`);
    expect(deploy!.text).toContain('BUILT: ${{ needs.build.outputs.sha256 }}');
    expect(deploy!.text).toContain('check built "$BUILT" ');
  });

  it('build-cubes-frontend.yml publishes only the head of main, also when it is started again on its own', () => {
    const { build, deploy } = jobsOf('build-cubes-frontend.yml');
    expect(build!.text).toContain('sha: ${{ steps.head.outputs.sha }}');
    expect(build!.steps[1]).toContain('echo "sha=$sha" >> "$GITHUB_OUTPUT"');
    expect(deploy!.steps[0]).toContain('ref: ${{ needs.build.outputs.sha }}');
    expect(deploy!.steps[1]).toMatch(/^name: Still the head of main\n[\s\S]*if \[ "\$sha" != "\$main" \]; then\n[^\n]*\n +exit 1\n/);
  });
});

describe('the step "Still the head of main"', () => {
  let dir: string;
  let main: string;
  let job: string;

  const git = (repo: string, ...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=x', '-c', 'user.email=x@example.org', ...args], { encoding: 'utf8' }).trim();
  /** The shell of the step as it stands in the workflow, run in the checkout of the job. */
  const run = () => {
    const step = jobsOf('build-cubes-frontend.yml')['deploy']!.steps.find((text) => text.startsWith('name: Still the head of main'))!;
    const shell = step.split('run: |\n')[1]!.replace(/^ {8}/gm, '');
    const r = spawnSync('bash', ['-e', '-c', shell], { cwd: job, encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'head-of-main-'));
    main = join(dir, 'main');
    job = join(dir, 'job');
    execFileSync('git', ['init', '--quiet', '-b', 'main', main]);
    git(main, 'commit', '--quiet', '--allow-empty', '-m', 'built');
    execFileSync('git', ['clone', '--quiet', `file://${main}`, job]);
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  it('lets the head of main pass', () => {
    expect(run()).toEqual({ status: 0, out: '' });
  });

  it('stops a build that main has moved past, and names both commits', () => {
    const built = git(job, 'rev-parse', 'HEAD');
    git(main, 'commit', '--quiet', '--allow-empty', '-m', 'newer');
    expect(run()).toEqual({ status: 1, out: `::error::${built} is not the head of main (${git(main, 'rev-parse', 'HEAD')}), not deployed\n` });
  });

  it('stops when main cannot be read', () => {
    git(main, 'branch', '-m', 'main', 'other');
    expect(run()).toEqual({ status: 128, out: expect.stringContaining("couldn't find remote ref main") });
  });
});

describe('the deploy tool', () => {
  const { packages: { '': own, ...locked } } = JSON.parse(read('.github/deploy-tool/package-lock.json')) as
    { packages: Record<string, { version: string; resolved?: string; integrity?: string; hasInstallScript?: boolean; dependencies?: object }> };

  it('is one package of an exact version', () => {
    const exact = { 'angular-cli-ghpages': expect.stringMatching(/^\d+\.\d+\.\d+$/) };
    expect(JSON.parse(read('.github/deploy-tool/package.json')).dependencies).toEqual(exact);
    expect(own!.dependencies).toEqual(exact);
  });

  it('has the address and the hash of every package in its lockfile, and none with an install script', () => {
    expect(Object.keys(locked)).toContain('node_modules/angular-cli-ghpages');
    const odd = Object.entries(locked).filter(([, p]) =>
      !p.resolved?.startsWith('https://registry.npmjs.org/') || !p.integrity?.startsWith('sha512-') || p.hasInstallScript);
    expect(odd.map(([path]) => path)).toEqual([]);
  });
});
